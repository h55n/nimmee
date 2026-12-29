BEGIN;
CREATE SCHEMA cloud_queue;
REVOKE ALL ON SCHEMA cloud_queue FROM PUBLIC;
SET LOCAL search_path=cloud_queue,pg_catalog;

CREATE TABLE routine (
  workspace uuid NOT NULL, id uuid NOT NULL, owner_id uuid NOT NULL,
  revision bigint NOT NULL CHECK(revision>0), grant_revision bigint NOT NULL CHECK(grant_revision>0),
  enabled boolean NOT NULL, next_due timestamptz CHECK(isfinite(next_due)),
  authority_epoch bigint NOT NULL DEFAULT 1 CHECK(authority_epoch>0),
  PRIMARY KEY(workspace,id)
);
CREATE FUNCTION advance_authority() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF (NEW.workspace,NEW.id,NEW.authority_epoch) IS DISTINCT FROM (OLD.workspace,OLD.id,OLD.authority_epoch)
    THEN RAISE EXCEPTION 'immutable_authority'; END IF;
  IF (NEW.enabled,NEW.owner_id,NEW.revision,NEW.grant_revision)
      IS DISTINCT FROM (OLD.enabled,OLD.owner_id,OLD.revision,OLD.grant_revision)
    THEN NEW.authority_epoch:=OLD.authority_epoch+1; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER advance_authority BEFORE UPDATE ON routine
  FOR EACH ROW EXECUTE FUNCTION advance_authority();

CREATE TABLE occurrence (
  workspace uuid NOT NULL, routine_id uuid NOT NULL, due timestamptz NOT NULL CHECK(isfinite(due)),
  next_slot timestamptz CHECK(next_slot>due AND isfinite(next_slot)), run_id uuid NOT NULL DEFAULT gen_random_uuid(), owner_id uuid NOT NULL,
  revision bigint NOT NULL, grant_revision bigint NOT NULL,
  authority_epoch bigint NOT NULL CHECK(authority_epoch>0),
  generation integer NOT NULL DEFAULT 0 CHECK(generation BETWEEN 0 AND 5),
  worker uuid, lease_end timestamptz, accepted_at timestamptz,
  PRIMARY KEY(workspace,routine_id,due), UNIQUE(workspace,run_id),
  FOREIGN KEY(workspace,routine_id) REFERENCES routine(workspace,id),
  CHECK((generation=0 AND worker IS NULL AND lease_end IS NULL) OR
        (generation>0 AND worker IS NOT NULL AND lease_end IS NOT NULL AND isfinite(lease_end))),
  CHECK(accepted_at IS NULL OR (generation>0 AND accepted_at>=due AND accepted_at<lease_end))
);
CREATE INDEX ready_slots ON occurrence(workspace,due,run_id) WHERE accepted_at IS NULL AND generation<5;
CREATE INDEX expired_slots ON occurrence(workspace,lease_end) WHERE accepted_at IS NULL AND generation=5;
CREATE FUNCTION scope_id() RETURNS uuid LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE w uuid:=nullif(current_setting('nimmee.workspace_id',true),'')::uuid;
BEGIN
  IF w IS NULL OR current_setting('transaction_isolation')<>'serializable' THEN
    RAISE EXCEPTION 'invalid_context';
  END IF;
  RETURN w;
END $$;
ALTER TABLE routine ENABLE ROW LEVEL SECURITY;
ALTER TABLE routine FORCE ROW LEVEL SECURITY;
ALTER TABLE occurrence ENABLE ROW LEVEL SECURITY;
ALTER TABLE occurrence FORCE ROW LEVEL SECURITY;
CREATE POLICY routine_scope ON routine USING(workspace=scope_id());
CREATE POLICY occurrence_scope ON occurrence USING(workspace=scope_id());

CREATE FUNCTION enqueue(r uuid,rev bigint,expected_epoch bigint,slot timestamptz,following timestamptz,t timestamptz)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,cloud_queue AS $$
DECLARE w uuid:=scope_id(); current_row routine%ROWTYPE; prior occurrence%ROWTYPE; result uuid;
BEGIN
  SELECT * INTO STRICT current_row FROM routine WHERE workspace=w AND id=r FOR UPDATE;
  SELECT * INTO prior FROM occurrence WHERE workspace=w AND routine_id=r AND due=slot;
  IF FOUND THEN
    IF (prior.revision,prior.next_slot) IS DISTINCT FROM (rev,following) THEN RAISE EXCEPTION 'slot_conflict'; END IF;
    RETURN prior.run_id;
  END IF;
  IF current_row.authority_epoch IS DISTINCT FROM expected_epoch OR NOT current_row.enabled OR current_row.revision IS DISTINCT FROM rev OR slot IS NULL
     OR current_row.next_due IS DISTINCT FROM slot OR t IS NULL OR NOT isfinite(t) OR slot>t
     OR (following IS NOT NULL AND (NOT isfinite(following) OR following<=slot))
     THEN RAISE EXCEPTION 'not_due'; END IF;
  INSERT INTO occurrence(workspace,routine_id,due,next_slot,owner_id,revision,grant_revision,authority_epoch)
    VALUES(w,r,slot,following,current_row.owner_id,rev,current_row.grant_revision,current_row.authority_epoch) RETURNING run_id INTO result;
  UPDATE routine SET next_due=following WHERE workspace=w AND id=r;
  RETURN result;
END $$;

CREATE FUNCTION claim_delivery(worker_id uuid,t timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,cloud_queue AS $$
DECLARE w uuid:=scope_id(); item occurrence%ROWTYPE;
BEGIN
  IF worker_id IS NULL OR t IS NULL OR NOT isfinite(t) THEN RAISE EXCEPTION 'invalid_claim'; END IF;
  SELECT o.* INTO item FROM occurrence o JOIN routine r ON r.workspace=o.workspace AND r.id=o.routine_id
    WHERE o.workspace=w AND r.enabled AND r.authority_epoch=o.authority_epoch AND (r.revision,r.owner_id,r.grant_revision)=(o.revision,o.owner_id,o.grant_revision)
      AND o.accepted_at IS NULL AND o.generation<5 AND o.due<=t AND (o.lease_end IS NULL OR o.lease_end<=t)
    ORDER BY o.due,o.run_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'null'::jsonb; END IF;
  UPDATE occurrence SET generation=generation+1,worker=worker_id,lease_end=t+interval '30 seconds'
    WHERE workspace=w AND run_id=item.run_id RETURNING * INTO item;
  RETURN jsonb_build_object('run',item.run_id,'generation',item.generation,'routine',item.routine_id,
    'due',item.due,'authorityEpoch',item.authority_epoch::text,'revision',item.revision::text,'grantRevision',item.grant_revision::text,'expires',item.lease_end);
END $$;

CREATE FUNCTION accept_delivery(job uuid,worker_id uuid,gen integer,t timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,cloud_queue AS $$
DECLARE w uuid:=scope_id(); item occurrence%ROWTYPE; source routine%ROWTYPE;
BEGIN
  SELECT * INTO STRICT source FROM routine WHERE workspace=w AND id=(
    SELECT routine_id FROM occurrence WHERE workspace=w AND run_id=job) FOR UPDATE;
  SELECT * INTO STRICT item FROM occurrence WHERE workspace=w AND run_id=job FOR UPDATE;
  IF (item.worker,item.generation) IS DISTINCT FROM (worker_id,gen) OR item.generation=0
    THEN RAISE EXCEPTION 'stale_delivery'; END IF;
  IF item.accepted_at IS NOT NULL THEN RETURN false; END IF;
  IF NOT source.enabled OR source.authority_epoch<>item.authority_epoch OR (source.owner_id,source.revision,source.grant_revision)
      IS DISTINCT FROM (item.owner_id,item.revision,item.grant_revision)
    OR t IS NULL OR t<item.lease_end-interval '30 seconds' OR t>=item.lease_end
    THEN RAISE EXCEPTION 'stale_delivery'; END IF;
  UPDATE occurrence SET accepted_at=t WHERE workspace=w AND run_id=job;
  RETURN true;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA cloud_queue FROM PUBLIC;
COMMIT;
