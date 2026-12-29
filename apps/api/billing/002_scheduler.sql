BEGIN;
SET LOCAL search_path TO nimmee_billing,pg_catalog;
CREATE TABLE scheduled_step (
  workspace_id ident NOT NULL,
  hold_id ident NOT NULL,
  step_key bytea NOT NULL,
  command jsonb NOT NULL,
  binding jsonb NOT NULL,
  PRIMARY KEY(workspace_id,step_key),
  UNIQUE(workspace_id,hold_id),
  FOREIGN KEY(workspace_id,hold_id) REFERENCES usage_hold(workspace_id,id)
);
ALTER TABLE scheduled_step ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_step FORCE ROW LEVEL SECURITY;
CREATE POLICY scheduled_workspace ON scheduled_step USING
  (workspace_id=nullif(current_setting('nimmee.workspace_id',true),''));
CREATE TRIGGER immutable_step BEFORE UPDATE OR DELETE ON scheduled_step
  FOR EACH ROW EXECUTE FUNCTION protect_settlement();

CREATE FUNCTION guard_scheduled_step() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
BEGIN
  IF EXISTS(SELECT FROM scheduled_step WHERE workspace_id=NEW.workspace_id AND step_key=NEW.logical_key)
    THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_ordinary_reserve AFTER INSERT ON usage_hold
  FOR EACH ROW EXECUTE FUNCTION guard_scheduled_step();
REVOKE ALL ON FUNCTION guard_scheduled_step() FROM PUBLIC;

CREATE FUNCTION scheduled_status(c jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); s scheduled_step%ROWTYPE;
BEGIN
  IF (c->>'workspace') IS DISTINCT FROM w THEN RAISE EXCEPTION 'scheduler_scope'; END IF;
  SELECT * INTO s FROM scheduled_step WHERE workspace_id=w AND step_key=tuple_key(w,c->>'run',c->>'step');
  IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;
  IF s.command IS DISTINCT FROM c THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  RETURN (SELECT jsonb_build_object('dispatch',false,'state',state)
    FROM usage_hold WHERE workspace_id=w AND id=s.hold_id);
END $$;

CREATE FUNCTION schedule_synthetic(c jsonb,p jsonb,slots integer,at_time timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); prior jsonb; b jsonb:=p->'binding'; a jsonb:=p->'reserve'; allocation jsonb;
BEGIN
  PERFORM 1 FROM wallet WHERE workspace_id=w FOR UPDATE;
  prior:=scheduled_status(c);
  IF prior<>'null'::jsonb THEN RETURN prior; END IF;
  IF slots IS NULL OR slots NOT BETWEEN 1 AND 20 OR
    (SELECT count(*) FROM usage_hold WHERE workspace_id=w AND state IN ('held','unknown'))>=slots
    THEN RAISE EXCEPTION 'scheduler_capacity'; END IF;
  IF EXISTS(SELECT FROM usage_hold WHERE workspace_id=w AND logical_key=tuple_key(w,c->>'run',c->>'step'))
    THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  IF (p->>'kind',p->>'workspace',p->>'request',p->>'intentDigest',b->>'provider')
     IS DISTINCT FROM ('estimate',w,c->>'request',c->>'intentDigest','synthetic')
    OR nullif(c->>'request','') IS NULL OR nullif(c->>'intentDigest','') IS NULL
    OR nullif(b->>'model','') IS NULL OR nullif(b->>'revision','') IS NULL
    OR a IS DISTINCT FROM jsonb_build_array(c->'hold',c->'run',c->'step',c->'attempt',b->'route',
       a->5,b->'provider',b->'account',p->>'maximumMicroUsd')
    OR NOT coalesce(extract(epoch FROM at_time)*1000 >= (p->>'estimatedAt')::bigint
       AND extract(epoch FROM at_time)*1000 < (p->>'expires')::bigint,false)
    THEN RAISE EXCEPTION 'scheduler_scope'; END IF;
  allocation:=reserve(a->>0,a->>1,a->>2,(a->>3)::integer,a->>4,a->>5,a->>6,a->>7,(a->>8)::amount,at_time);
  IF (allocation->>'included',allocation->>'prepaid',allocation->>'replay')
     IS DISTINCT FROM (p->>'includedMicroUsd',p->>'prepaidMicroUsd','false')
    THEN RAISE EXCEPTION 'scheduler_funding_changed'; END IF;
  INSERT INTO scheduled_step VALUES(w,c->>'hold',tuple_key(w,c->>'run',c->>'step'),c,b);
  RETURN take_synthetic(c->>'hold',at_time) || jsonb_build_object('model',b->>'model','bindingRevision',b->>'revision');
END $$;
REVOKE ALL ON scheduled_step FROM PUBLIC;
REVOKE ALL ON FUNCTION scheduled_status(jsonb),schedule_synthetic(jsonb,jsonb,integer,timestamptz) FROM PUBLIC;
COMMIT;
