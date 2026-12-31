CREATE TABLE fixture_result.retry_claim (
  workspace uuid NOT NULL, child uuid NOT NULL, worker uuid NOT NULL,
  generation integer NOT NULL CHECK (generation BETWEEN 1 AND 5),
  expires_ms bigint NOT NULL, command jsonb NOT NULL, admitted boolean NOT NULL,
  effect_revision bigint NOT NULL,
  PRIMARY KEY(workspace,child),
  FOREIGN KEY(workspace,child) REFERENCES fixture_result.retry(workspace,child)
);

CREATE FUNCTION fixture_result.guard_retry(w uuid, actor uuid, routine_id_arg uuid, worker_arg uuid,
  device_arg integer, child_arg uuid, gen integer, at_ms bigint, expected jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  link fixture_result.retry%ROWTYPE;
  permit fixture_result.permission%ROWTYPE;
  lease fixture_result.retry_claim%ROWTYPE;
  original jsonb;
  cmd jsonb;
BEGIN
  IF current_user <> 'test_admin' OR current_setting('transaction_isolation') <> 'serializable'
    OR at_ms IS NULL OR at_ms < 0 THEN RAISE EXCEPTION 'fixture_authority_denied'; END IF;
  SELECT * INTO link FROM fixture_result.retry
    WHERE workspace=w AND principal=actor AND child=child_arg FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'scheduler_scope'; END IF;
  SELECT * INTO permit FROM fixture_result.permission
    WHERE workspace=w AND principal=actor AND run_id=link.parent AND review_id=link.review_id
      AND device=device_arg AND effect_id=link.effect_id AND enabled AND expires_ms>at_ms
      AND warning_version='duplicate-effects-v1' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fixture_authority_denied'; END IF;
  PERFORM fixture_access.require_enrollment(w,actor,device_arg,permit.member_revision,permit.device_revision);
  SELECT d.command INTO original FROM cloud_queue.occurrence o
    JOIN cloud_queue.routine r ON r.workspace=o.workspace AND r.id=o.routine_id
    JOIN nimmee_billing.delivery_command d ON d.workspace_id=o.workspace AND d.job=o.run_id
    JOIN fixture_result.origin b ON b.workspace=o.workspace AND b.run_id=o.run_id
    WHERE o.workspace=w AND o.run_id=link.parent AND o.owner_id=actor AND r.owner_id=actor
      AND b.owner_id=actor AND r.id=routine_id_arg AND o.accepted_at IS NOT NULL AND r.enabled
      AND (r.revision,r.grant_revision,r.authority_epoch)=(permit.routine_revision,permit.grant_revision,permit.authority_epoch)
      AND (o.revision,o.grant_revision,o.authority_epoch)=(r.revision,r.grant_revision,r.authority_epoch)
    FOR SHARE OF o,r,d,b;
  IF NOT FOUND THEN RAISE EXCEPTION 'fixture_authority_denied'; END IF;
  cmd:=original || jsonb_build_object('run',child_arg,'hold','retry-'||child_arg::text,'request',child_arg);
  SELECT * INTO lease FROM fixture_result.retry_claim WHERE workspace=w AND child=child_arg FOR UPDATE;
  IF FOUND AND lease.command IS DISTINCT FROM cmd THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  IF NOT coalesce(lease.admitted,false) THEN
    IF EXISTS(SELECT FROM nimmee_billing.usage_hold WHERE workspace_id=w::text
      AND (run_id=child_arg::text OR id=cmd->>'hold')) OR
      EXISTS(SELECT FROM nimmee_billing.delivery_command WHERE workspace_id=w
      AND (job=child_arg OR command->>'hold'=cmd->>'hold')) THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
    PERFORM 1 FROM fixture_result.effect_review e JOIN fixture_result.outcome f USING(workspace,run_id)
      JOIN nimmee_billing.usage_hold h ON h.workspace_id=w::text AND h.id=original->>'hold'
      JOIN nimmee_billing.settlement s ON s.workspace_id=h.workspace_id AND s.hold_id=h.id
      WHERE e.workspace=w AND e.run_id=link.parent AND e.effect_id=link.effect_id AND e.resolved
        AND e.revision=permit.effect_revision AND f.status='failed' AND h.run_id=link.parent::text AND h.state='settled'
      FOR SHARE OF e,f,h,s;
    IF NOT FOUND THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  ELSIF NOT EXISTS(SELECT FROM nimmee_billing.scheduled_step
    WHERE workspace_id=w::text AND hold_id=cmd->>'hold' AND command=cmd) THEN
    RAISE EXCEPTION 'scheduler_conflict';
  END IF;
  IF gen IS NULL THEN
    IF lease.child IS NULL THEN
      INSERT INTO fixture_result.retry_claim VALUES(w,child_arg,worker_arg,1,at_ms+30000,cmd,false,permit.effect_revision)
        RETURNING * INTO lease;
    ELSIF NOT lease.admitted AND lease.expires_ms<=at_ms THEN
      IF lease.generation>=5 THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
      UPDATE fixture_result.retry_claim SET worker=worker_arg,generation=generation+1,expires_ms=at_ms+30000,
        effect_revision=permit.effect_revision
        WHERE workspace=w AND child=child_arg RETURNING * INTO lease;
    END IF;
  END IF;
  IF lease.worker IS DISTINCT FROM worker_arg OR (gen IS NOT NULL AND gen<>lease.generation)
     OR (NOT lease.admitted AND (lease.expires_ms<=at_ms OR lease.effect_revision<>permit.effect_revision))
  THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  IF expected IS NOT NULL THEN
    IF gen IS NULL OR expected IS DISTINCT FROM cmd THEN RAISE EXCEPTION 'scheduler_scope'; END IF;
    UPDATE fixture_result.retry_claim SET admitted=true WHERE workspace=w AND child=child_arg;
  END IF;
  PERFORM set_config('nimmee.retry',jsonb_build_object('generation',lease.generation,
    'command',cmd,'admitted',lease.admitted)::text,true);
END;
$$;
REVOKE ALL ON FUNCTION fixture_result.guard_retry(uuid,uuid,uuid,uuid,integer,uuid,integer,bigint,jsonb) FROM PUBLIC;

CREATE ROLE fixture_retry_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA fixture_result TO fixture_retry_reader;
GRANT SELECT ON fixture_result.retry,fixture_result.retry_claim TO fixture_retry_reader;
CREATE FUNCTION fixture_result.protect_retry_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  w text;
  job text;
  hold text;
BEGIN
  w:=NEW.workspace_id::text;
  IF TG_TABLE_NAME='delivery_command' THEN
    job:=NEW.job::text;
    hold:=NEW.command->>'hold';
  ELSE
    job:=NEW.run_id;
    hold:=NEW.id;
    IF TG_OP='UPDATE' AND (OLD.workspace_id,OLD.run_id,OLD.id,OLD.step_id,OLD.attempt)
       IS DISTINCT FROM (NEW.workspace_id,NEW.run_id,NEW.id,NEW.step_id,NEW.attempt)
    THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  END IF;
  IF hold LIKE 'retry-%' OR EXISTS(SELECT FROM fixture_result.retry r
       WHERE r.workspace::text=w AND r.child::text=job) THEN
    IF TG_TABLE_NAME='delivery_command' THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
    IF NOT EXISTS(SELECT FROM fixture_result.retry_claim c
      WHERE c.workspace::text=w AND c.child::text=job AND c.admitted
        AND c.command->>'hold'=hold AND c.command->>'step'=NEW.step_id
        AND c.command->>'attempt'=NEW.attempt::text)
    THEN RAISE EXCEPTION 'scheduler_conflict'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION fixture_result.protect_retry_identity() FROM PUBLIC;
ALTER FUNCTION fixture_result.protect_retry_identity() OWNER TO fixture_retry_reader;
CREATE TRIGGER child_hold_owner BEFORE INSERT OR UPDATE ON nimmee_billing.usage_hold
  FOR EACH ROW EXECUTE FUNCTION fixture_result.protect_retry_identity();
CREATE TRIGGER child_command_owner BEFORE INSERT ON nimmee_billing.delivery_command
  FOR EACH ROW EXECUTE FUNCTION fixture_result.protect_retry_identity();
