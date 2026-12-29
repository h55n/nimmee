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

CREATE FUNCTION admit_delivery(job_id uuid,worker_id uuid,gen integer,c jsonb,p jsonb,slots integer,t timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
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
COMMIT;
