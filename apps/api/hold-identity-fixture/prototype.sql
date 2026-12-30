-- Disposable design experiment only. Never apply to a live database.
BEGIN;
SET LOCAL search_path=nimmee_billing,pg_catalog;
LOCK TABLE delivery_command, usage_hold IN ACCESS EXCLUSIVE MODE;
DO $preflight$
BEGIN
  IF EXISTS(SELECT FROM delivery_command WHERE jsonb_typeof(command->'hold') IS DISTINCT FROM 'string'
       OR command->>'hold' IS NULL) THEN RAISE EXCEPTION 'hold_identity_invalid'; END IF;
  -- The existing ident domain bounds the exact opaque bytewise identifier.
  PERFORM (command->>'hold')::ident FROM delivery_command;
  IF EXISTS(SELECT FROM delivery_command GROUP BY workspace_id, (command->>'hold') COLLATE "C" HAVING count(*)>1)
    THEN RAISE EXCEPTION 'hold_identity_duplicate'; END IF;
  IF EXISTS(SELECT FROM delivery_command d JOIN usage_hold h ON h.workspace_id=d.workspace_id::text
      AND (h.id=(d.command->>'hold') COLLATE "C" OR h.run_id=d.job::text)
    WHERE (h.id,h.run_id,h.step_id,to_jsonb(h.attempt)) IS DISTINCT FROM
          ((d.command->>'hold') COLLATE "C",d.job::text,d.command->>'step',d.command->'attempt'))
    THEN RAISE EXCEPTION 'hold_identity_conflict'; END IF;
END $preflight$;
ALTER TABLE delivery_command ADD CONSTRAINT fixture_hold_identity CHECK (
  jsonb_typeof(command->'hold')='string' AND (command->>'hold')::ident IS NOT NULL);
ALTER TABLE delivery_command ADD COLUMN fixture_hold_id ident
  GENERATED ALWAYS AS ((command->>'hold')::ident) STORED NOT NULL;
CREATE UNIQUE INDEX fixture_hold_identity_unique ON delivery_command(workspace_id,fixture_hold_id);

CREATE OR REPLACE FUNCTION register_delivery() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
DECLARE h ident;
BEGIN
  IF jsonb_typeof(NEW.command->'hold') IS DISTINCT FROM 'string' THEN RAISE EXCEPTION 'hold_identity_invalid'; END IF;
  h:=(NEW.command->>'hold')::ident;
  IF h IS NULL THEN RAISE EXCEPTION 'hold_identity_invalid'; END IF;
  UPDATE cloud_queue.occurrence SET generation=generation
    WHERE workspace=NEW.workspace_id AND run_id=NEW.job AND accepted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'delivery_already_used'; END IF;
  -- Match the existing occurrence then wallet lock order.
  UPDATE wallet SET prepaid_held=prepaid_held WHERE workspace_id=NEW.workspace_id::text;
  IF NOT FOUND OR EXISTS(SELECT FROM usage_hold WHERE workspace_id=NEW.workspace_id::text AND run_id=NEW.job::text)
    THEN RAISE EXCEPTION 'delivery_already_used'; END IF;
  IF EXISTS(SELECT FROM usage_hold WHERE workspace_id=NEW.workspace_id::text AND id=h)
     OR EXISTS(SELECT FROM delivery_command WHERE workspace_id=NEW.workspace_id AND fixture_hold_id=h)
    THEN RAISE EXCEPTION 'delivery_hold_conflict'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION guard_delivery_path() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
BEGIN
  IF TG_TABLE_SCHEMA='cloud_queue' THEN
    IF current_user<>'nimmee_delivery_executor' AND EXISTS(
      SELECT FROM delivery_command WHERE workspace_id=NEW.workspace AND job=NEW.run_id)
      THEN RAISE EXCEPTION 'delivery_bridge_required'; END IF;
  ELSE
    IF current_user<>'nimmee_delivery_executor' AND EXISTS(
      SELECT FROM delivery_command d WHERE d.workspace_id::text=NEW.workspace_id AND d.job::text=NEW.run_id)
      THEN RAISE EXCEPTION 'delivery_bridge_required'; END IF;
    IF EXISTS(SELECT FROM delivery_command d WHERE d.workspace_id::text=NEW.workspace_id
      AND (d.job::text=NEW.run_id OR d.fixture_hold_id=NEW.id)
      AND (current_user<>'nimmee_delivery_executor' OR
        (d.job::text,d.fixture_hold_id,d.command->>'step',d.command->'attempt')
        IS DISTINCT FROM (NEW.run_id,NEW.id,NEW.step_id,to_jsonb(NEW.attempt))))
      THEN RAISE EXCEPTION 'delivery_hold_conflict'; END IF;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
