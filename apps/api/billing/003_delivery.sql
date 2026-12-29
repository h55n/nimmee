BEGIN;
SET LOCAL search_path=nimmee_billing,pg_catalog;
CREATE TABLE delivery_command (
  workspace_id uuid NOT NULL, job uuid NOT NULL, command jsonb NOT NULL,
  PRIMARY KEY(workspace_id,job),
  FOREIGN KEY(workspace_id,job) REFERENCES cloud_queue.occurrence(workspace,run_id),
  CHECK(jsonb_typeof(command)='object' AND command ?& ARRAY['workspace','run','step','attempt','hold','request','intentDigest']
    AND (command->'workspace') IS NOT DISTINCT FROM to_jsonb(workspace_id::text)
    AND (command->'run') IS NOT DISTINCT FROM to_jsonb(job::text))
);
ALTER TABLE delivery_command ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_command FORCE ROW LEVEL SECURITY;
CREATE POLICY command_scope ON delivery_command USING(workspace_id::text=require_context());
CREATE TRIGGER immutable_delivery BEFORE UPDATE OR DELETE ON delivery_command
  FOR EACH ROW EXECUTE FUNCTION protect_settlement();

CREATE ROLE nimmee_delivery_executor NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO nimmee_delivery_executor;
GRANT SELECT ON delivery_command,rate,quarantined_route,charge_binding TO nimmee_delivery_executor;
GRANT SELECT,UPDATE ON wallet,allowance,cloud_queue.occurrence TO nimmee_delivery_executor;
GRANT SELECT,UPDATE(next_due) ON cloud_queue.routine TO nimmee_delivery_executor;
GRANT SELECT,INSERT,UPDATE ON usage_hold TO nimmee_delivery_executor;
GRANT SELECT,INSERT ON dispatch_outbox,scheduled_step TO nimmee_delivery_executor;
GRANT EXECUTE ON FUNCTION cloud_queue.scope_id(),cloud_queue.accept_delivery(uuid,uuid,integer,timestamptz),
  require_context(),tuple_key(text,text,text),scheduled_status(jsonb),
  schedule_synthetic(jsonb,jsonb,integer,timestamptz),take_synthetic(ident,timestamptz),
  reserve(ident,ident,ident,integer,ident,ident,ident,ident,amount,timestamptz) TO nimmee_delivery_executor;

CREATE FUNCTION register_delivery() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
BEGIN
  UPDATE cloud_queue.occurrence SET generation=generation
    WHERE workspace=NEW.workspace_id AND run_id=NEW.job AND accepted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'delivery_already_used'; END IF;
  UPDATE wallet SET prepaid_held=prepaid_held WHERE workspace_id=NEW.workspace_id::text;
  IF NOT FOUND OR EXISTS(SELECT FROM usage_hold WHERE workspace_id=NEW.workspace_id::text AND run_id=NEW.job::text)
    THEN RAISE EXCEPTION 'delivery_already_used'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER register_before_use BEFORE INSERT ON delivery_command
  FOR EACH ROW EXECUTE FUNCTION register_delivery();

CREATE FUNCTION enqueue_delivery(r uuid,rev bigint,epoch bigint,slot timestamptz,following timestamptz,
                                 t timestamptz,step_id ident,hold_id ident,request_id ident,intent text)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
DECLARE w text:=require_context(); job_id uuid; expected jsonb; prior jsonb;
BEGIN
  IF w IS DISTINCT FROM cloud_queue.scope_id()::text OR num_nulls(step_id,hold_id,request_id,intent)>0
    OR length(intent)<>64 OR intent ~ '[^0-9a-f]' THEN RAISE EXCEPTION 'invalid_delivery'; END IF;
  job_id:=cloud_queue.enqueue(r,rev,epoch,slot,following,t);
  expected:=jsonb_build_object('workspace',w,'run',job_id::text,'step',step_id,'attempt',1,
    'hold',hold_id,'request',request_id,'intentDigest',intent);
  SELECT command INTO prior FROM delivery_command WHERE workspace_id=w::uuid AND job=job_id;
  IF FOUND THEN
    IF prior IS DISTINCT FROM expected THEN RAISE EXCEPTION 'delivery_command_conflict'; END IF;
    RETURN job_id;
  END IF;
  INSERT INTO delivery_command(workspace_id,job,command) VALUES(w::uuid,job_id,expected);
  RETURN job_id;
END $$;
REVOKE ALL ON FUNCTION enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,ident,ident,ident,text) FROM PUBLIC;

CREATE FUNCTION guard_delivery_path() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
BEGIN
  IF current_user='nimmee_delivery_executor' THEN RETURN NEW; END IF;
  IF TG_TABLE_SCHEMA='cloud_queue' THEN
    IF EXISTS(SELECT FROM delivery_command WHERE workspace_id=NEW.workspace AND job=NEW.run_id)
      THEN RAISE EXCEPTION 'delivery_bridge_required'; END IF;
  ELSIF EXISTS(SELECT FROM delivery_command WHERE workspace_id::text=NEW.workspace_id AND job::text=NEW.run_id)
    THEN RAISE EXCEPTION 'delivery_bridge_required';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER require_bridge_ack BEFORE UPDATE OF accepted_at ON cloud_queue.occurrence
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_path();
CREATE TRIGGER require_bridge_hold BEFORE INSERT ON usage_hold
  FOR EACH ROW EXECUTE FUNCTION guard_delivery_path();
CREATE TRIGGER require_bridge_dispatch BEFORE UPDATE OF state ON usage_hold
  FOR EACH ROW WHEN (OLD.state='held' AND NEW.state='unknown') EXECUTE FUNCTION guard_delivery_path();
REVOKE ALL ON FUNCTION register_delivery(),guard_delivery_path() FROM PUBLIC;

CREATE FUNCTION admit_delivery(job_id uuid,worker_id uuid,gen integer,c jsonb,p jsonb,slots integer,t timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
DECLARE w text:=require_context(); result jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM delivery_command WHERE workspace_id::text=w AND job=job_id AND command=c)
    THEN RAISE EXCEPTION 'delivery_scope'; END IF;
  IF NOT cloud_queue.accept_delivery(job_id,worker_id,gen,t) THEN
    result:=scheduled_status(c);
    IF result IS NULL OR result='null'::jsonb THEN RAISE EXCEPTION 'missing_admission'; END IF;
    RETURN result;
  END IF;
  result:=schedule_synthetic(c,p,slots,t);
  IF result->'dispatch' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'delivery_conflict'; END IF;
  RETURN result;
END $$;
REVOKE ALL ON delivery_command FROM PUBLIC;
REVOKE ALL ON FUNCTION admit_delivery(uuid,uuid,integer,jsonb,jsonb,integer,timestamptz) FROM PUBLIC;
ALTER FUNCTION admit_delivery(uuid,uuid,integer,jsonb,jsonb,integer,timestamptz) OWNER TO nimmee_delivery_executor;
COMMIT;
