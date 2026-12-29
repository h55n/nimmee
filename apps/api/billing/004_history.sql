BEGIN;
SET LOCAL search_path=nimmee_billing,pg_catalog;
CREATE INDEX occurrence_history ON cloud_queue.occurrence
  (workspace,routine_id,owner_id,authority_epoch,due DESC);
CREATE ROLE nimmee_history_projection NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA cloud_queue,nimmee_billing TO nimmee_history_projection;
GRANT EXECUTE ON FUNCTION require_context(),cloud_queue.scope_id() TO nimmee_history_projection;
GRANT SELECT(workspace,id,owner_id,authority_epoch) ON cloud_queue.routine TO nimmee_history_projection;
GRANT SELECT(workspace,routine_id,owner_id,authority_epoch,run_id,due,generation,lease_end,accepted_at)
  ON cloud_queue.occurrence TO nimmee_history_projection;
GRANT SELECT ON delivery_command TO nimmee_history_projection;
GRANT SELECT(workspace_id,id,run_id,state) ON usage_hold TO nimmee_history_projection;
GRANT SELECT(workspace_id,hold_id) ON settlement TO nimmee_history_projection;

CREATE FUNCTION run_history(r uuid,expected_epoch bigint,after_run uuid,page_size integer,observed timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,nimmee_billing,pg_temp AS $$
DECLARE
  w text:=require_context(); tenant uuid:=cloud_queue.scope_id();
  principal uuid:=nullif(current_setting('nimmee.owner_id',true),'')::uuid;
  boundary timestamptz:='infinity'; item record; last_run uuid; rows_json jsonb:='[]';
BEGIN
  IF current_setting('transaction_read_only')<>'on' OR w<>tenant::text OR principal IS NULL
    OR observed IS NULL OR NOT isfinite(observed) OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 50
    OR NOT EXISTS(SELECT FROM cloud_queue.routine WHERE workspace=tenant AND id=r
      AND owner_id=principal AND authority_epoch=expected_epoch)
    THEN RAISE EXCEPTION 'history_unavailable'; END IF;
  IF after_run IS NOT NULL THEN
    SELECT due INTO boundary FROM cloud_queue.occurrence
      WHERE workspace=tenant AND routine_id=r AND owner_id=principal
        AND authority_epoch=expected_epoch AND run_id=after_run;
    IF NOT FOUND THEN RAISE EXCEPTION 'history_unavailable'; END IF;
  END IF;
  FOR item IN
    SELECT o.run_id,o.due,
      CASE
        WHEN d.job IS NULL THEN 'unavailable'
        WHEN o.accepted_at IS NULL AND o.lease_end>observed THEN 'leased'
        WHEN o.accepted_at IS NULL AND o.generation=5 THEN 'review'
        WHEN o.accepted_at IS NULL THEN 'queued'
        WHEN h.state='settled' AND s.hold_id IS NOT NULL THEN 'settled'
        WHEN h.state='unknown' THEN 'reconciling'
        ELSE 'unavailable'
      END AS status
    FROM cloud_queue.occurrence o
    LEFT JOIN delivery_command d ON d.workspace_id=o.workspace AND d.job=o.run_id
    LEFT JOIN usage_hold h ON h.workspace_id=w AND h.id=d.command->>'hold' AND h.run_id=o.run_id::text
    LEFT JOIN settlement s ON s.workspace_id=w AND s.hold_id=h.id
    WHERE o.workspace=tenant AND o.routine_id=r AND o.owner_id=principal
      AND o.authority_epoch=expected_epoch AND o.due<boundary
    ORDER BY o.due DESC LIMIT page_size+1
  LOOP
    IF jsonb_array_length(rows_json)=page_size THEN
      RETURN jsonb_build_object('rows',rows_json,'next',last_run);
    END IF;
    last_run:=item.run_id;
    rows_json:=rows_json||jsonb_build_array(jsonb_build_object('run',last_run,'status',item.status,
      'due',to_char(item.due AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  END LOOP;
  RETURN jsonb_build_object('rows',rows_json,'next',NULL);
END $$;
REVOKE ALL ON FUNCTION run_history(uuid,bigint,uuid,integer,timestamptz) FROM PUBLIC;
ALTER FUNCTION run_history(uuid,bigint,uuid,integer,timestamptz) OWNER TO nimmee_history_projection;
COMMIT;
