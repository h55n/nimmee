CREATE TABLE fixture_result.effect_review (
  workspace uuid NOT NULL, run_id uuid NOT NULL, effect_id uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0), resolved boolean NOT NULL,
  PRIMARY KEY (workspace,run_id),
  FOREIGN KEY (workspace,run_id) REFERENCES fixture_result.outcome
);

CREATE TABLE fixture_result.permission (
  workspace uuid NOT NULL, run_id uuid NOT NULL, principal uuid NOT NULL,
  device integer NOT NULL, member_revision bigint NOT NULL, device_revision bigint NOT NULL,
  review_id uuid NOT NULL, effect_revision bigint NOT NULL, effect_id uuid NOT NULL,
  expires_ms bigint NOT NULL, enabled boolean NOT NULL,
  warning_version text NOT NULL, routine_revision bigint NOT NULL,
  grant_revision bigint NOT NULL, authority_epoch bigint NOT NULL,
  PRIMARY KEY (workspace,review_id),
  FOREIGN KEY (workspace,run_id) REFERENCES fixture_result.outcome
);

CREATE TABLE fixture_result.retry (
  workspace uuid NOT NULL, parent uuid NOT NULL, principal uuid NOT NULL,
  request_id uuid NOT NULL, review_id uuid NOT NULL, effect_id uuid NOT NULL,
  child uuid NOT NULL DEFAULT gen_random_uuid() CHECK (child <> parent),
  state text NOT NULL DEFAULT 'awaiting_admission' CHECK (state='awaiting_admission'),
  PRIMARY KEY (workspace,parent), UNIQUE (workspace,child),
  UNIQUE (workspace,principal,request_id),
  FOREIGN KEY (workspace,parent) REFERENCES fixture_result.outcome,
  FOREIGN KEY (workspace,review_id) REFERENCES fixture_result.permission
);

CREATE FUNCTION fixture_result.request_retry(
  w uuid, actor uuid, p_run uuid, request_key uuid, review_key uuid,
  acknowledged text, observed_ms bigint
) RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE
  permit fixture_result.permission%ROWTYPE;
  receipt fixture_result.retry%ROWTYPE;
  result_id uuid;
BEGIN
  IF current_user <> 'test_admin' OR current_setting('transaction_isolation') <> 'serializable'
     OR current_setting('transaction_read_only') <> 'off' OR request_key IS NULL
     OR acknowledged IS DISTINCT FROM 'duplicate-effects-v1' OR observed_ms IS NULL OR observed_ms < 0
  THEN RAISE EXCEPTION 'retry_denied'; END IF;

  SELECT * INTO permit FROM fixture_result.permission
    WHERE workspace=w AND principal=actor AND run_id=p_run AND review_id=review_key
      AND enabled AND expires_ms>observed_ms AND warning_version=acknowledged FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'retry_denied'; END IF;
  PERFORM fixture_access.require_enrollment(w,actor,permit.device,permit.member_revision,permit.device_revision);

  PERFORM 1 FROM cloud_queue.occurrence o JOIN cloud_queue.routine r
    ON r.workspace=o.workspace AND r.id=o.routine_id
    WHERE o.workspace=w AND o.run_id=p_run AND o.owner_id=actor AND r.owner_id=actor
      AND (r.revision,r.grant_revision,r.authority_epoch)=(permit.routine_revision,permit.grant_revision,permit.authority_epoch)
      AND r.enabled AND o.accepted_at IS NOT NULL AND o.authority_epoch=r.authority_epoch
      AND o.revision=r.revision AND o.grant_revision=r.grant_revision FOR SHARE OF r,o;
  IF NOT FOUND THEN RAISE EXCEPTION 'retry_denied'; END IF;

  SELECT * INTO receipt FROM fixture_result.retry
    WHERE workspace=w AND principal=actor AND request_id=request_key;
  IF FOUND THEN
    IF receipt.parent<>p_run OR receipt.review_id<>review_key THEN RAISE EXCEPTION 'key_reused'; END IF;
    RETURN receipt.child;
  END IF;

  PERFORM 1 FROM fixture_result.outcome f JOIN fixture_result.effect_review e USING(workspace,run_id)
    WHERE f.workspace=w AND f.run_id=p_run AND f.status='failed' AND e.resolved
      AND e.revision=permit.effect_revision AND e.effect_id=permit.effect_id FOR SHARE OF f,e;
  IF NOT FOUND THEN RAISE EXCEPTION 'retry_unresolved'; END IF;

  PERFORM 1 FROM nimmee_billing.delivery_command d
    JOIN nimmee_billing.usage_hold h ON h.workspace_id=d.workspace_id::text AND h.id=d.command->>'hold'
    JOIN nimmee_billing.settlement s ON s.workspace_id=h.workspace_id AND s.hold_id=h.id
    WHERE d.workspace_id=w AND d.job=p_run AND h.run_id=p_run::text AND h.state='settled'
    FOR SHARE OF d,h,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'retry_unresolved'; END IF;

  INSERT INTO fixture_result.retry(workspace,parent,principal,request_id,review_id,effect_id)
    VALUES(w,p_run,actor,request_key,review_key,permit.effect_id)
    ON CONFLICT DO NOTHING RETURNING child INTO result_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'retry_conflict'; END IF;
  RETURN result_id;
END;
$$;
REVOKE ALL ON FUNCTION fixture_result.request_retry(uuid,uuid,uuid,uuid,uuid,text,bigint) FROM PUBLIC;
