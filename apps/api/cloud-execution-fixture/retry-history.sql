BEGIN;
CREATE ROLE fixture_retry_history_projection NOLOGIN NOSUPERUSER NOBYPASSRLS;
GRANT USAGE ON SCHEMA fixture_result,cloud_queue,nimmee_billing TO fixture_retry_history_projection;
GRANT EXECUTE ON FUNCTION cloud_queue.scope_id(),nimmee_billing.require_context() TO fixture_retry_history_projection;
GRANT SELECT(workspace,id,owner_id,authority_epoch,revision,grant_revision,enabled)
  ON cloud_queue.routine TO fixture_retry_history_projection;
GRANT SELECT(workspace,routine_id,owner_id,authority_epoch,revision,grant_revision,run_id,accepted_at)
  ON cloud_queue.occurrence TO fixture_retry_history_projection;
GRANT SELECT(workspace,child,parent,principal) ON fixture_result.retry TO fixture_retry_history_projection;
GRANT SELECT(workspace,child,generation,expires_ms,admitted,command)
  ON fixture_result.retry_claim TO fixture_retry_history_projection;
GRANT SELECT(workspace_id,hold_id,command,binding) ON nimmee_billing.scheduled_step TO fixture_retry_history_projection;
GRANT SELECT(workspace_id,id,run_id,step_id,attempt,route_id,provider_id,account_id,state)
  ON nimmee_billing.usage_hold TO fixture_retry_history_projection;
GRANT SELECT(workspace_id,hold_id,provider_id,account_id) ON nimmee_billing.settlement TO fixture_retry_history_projection;

CREATE FUNCTION fixture_result.retry_history(
  r uuid,expected_epoch bigint,rev bigint,grant_rev bigint,after_child uuid,page_size integer,observed_ms bigint
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  w text:=nimmee_billing.require_context();
  tenant uuid:=cloud_queue.scope_id();
  principal_arg uuid:=nullif(current_setting('nimmee.owner_id',true),'')::uuid;
  item record;
  last_child uuid;
  rows_json jsonb:='[]';
BEGIN
  IF current_setting('transaction_read_only')<>'on' OR w<>tenant::text OR principal_arg IS NULL
    OR observed_ms IS NULL OR observed_ms<0 OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 50
    OR NOT EXISTS(SELECT FROM cloud_queue.routine
      WHERE workspace=tenant AND id=r AND owner_id=principal_arg AND enabled
        AND (authority_epoch,revision,grant_revision)=(expected_epoch,rev,grant_rev))
    THEN RAISE EXCEPTION 'history_unavailable'; END IF;

  IF after_child IS NOT NULL AND NOT EXISTS(
    SELECT FROM fixture_result.retry l
    JOIN cloud_queue.occurrence o ON o.workspace=l.workspace AND o.run_id=l.parent
    WHERE l.workspace=tenant AND l.principal=principal_arg AND l.child=after_child
      AND o.routine_id=r AND o.owner_id=principal_arg AND o.accepted_at IS NOT NULL
      AND (o.authority_epoch,o.revision,o.grant_revision)=(expected_epoch,rev,grant_rev)
  ) THEN RAISE EXCEPTION 'history_unavailable'; END IF;

  FOR item IN
    WITH page AS (
      SELECT l.workspace,l.child,l.parent FROM fixture_result.retry l
      JOIN cloud_queue.occurrence o ON o.workspace=l.workspace AND o.run_id=l.parent
      WHERE l.workspace=tenant AND l.principal=principal_arg
        AND o.routine_id=r AND o.owner_id=principal_arg AND o.accepted_at IS NOT NULL
        AND (o.authority_epoch,o.revision,o.grant_revision)=(expected_epoch,rev,grant_rev)
        AND (after_child IS NULL OR l.child<after_child)
      ORDER BY l.child DESC LIMIT page_size+1
    )
    SELECT p.child,p.parent,
      CASE
        WHEN c.child IS NULL THEN 'waiting'
        WHEN (c.command->>'workspace',c.command->>'run',c.command->>'request',c.command->>'hold',c.command->'attempt')
          IS DISTINCT FROM (w,p.child::text,p.child::text,'retry-'||p.child::text,'1'::jsonb)
          OR nullif(c.command->>'step','') IS NULL THEN 'unavailable'
        WHEN NOT c.admitted AND c.expires_ms>observed_ms THEN 'leased'
        WHEN NOT c.admitted AND c.generation<5 THEN 'waiting'
        WHEN h.state='settled' AND s.hold_id IS NOT NULL THEN 'settled'
        WHEN h.state='unknown' AND s.hold_id IS NULL THEN 'reconciling'
        ELSE 'unavailable'
      END AS status
    FROM page p
    LEFT JOIN fixture_result.retry_claim c ON c.workspace=p.workspace AND c.child=p.child
    LEFT JOIN nimmee_billing.scheduled_step step ON c.admitted AND step.workspace_id=w
      AND step.hold_id='retry-'||p.child::text AND step.command=c.command
    LEFT JOIN nimmee_billing.usage_hold h ON h.workspace_id=step.workspace_id AND h.id=step.hold_id
      AND h.run_id=p.child::text AND h.step_id=c.command->>'step' AND h.attempt=1
      AND h.provider_id='synthetic' AND h.provider_id=step.binding->>'provider'
      AND h.route_id=step.binding->>'route' AND h.account_id=step.binding->>'account'
    LEFT JOIN nimmee_billing.settlement s ON s.workspace_id=h.workspace_id AND s.hold_id=h.id
      AND s.provider_id=h.provider_id AND s.account_id=h.account_id
    ORDER BY p.child DESC
  LOOP
    IF jsonb_array_length(rows_json)=page_size THEN
      RETURN jsonb_build_object('rows',rows_json,'next',last_child);
    END IF;
    last_child:=item.child;
    rows_json:=rows_json||jsonb_build_array(jsonb_build_object('child',item.child,'parent',item.parent,'status',item.status));
  END LOOP;
  RETURN jsonb_build_object('rows',rows_json,'next',NULL);
END $$;
REVOKE ALL ON FUNCTION fixture_result.retry_history(uuid,bigint,bigint,bigint,uuid,integer,bigint) FROM PUBLIC;
ALTER FUNCTION fixture_result.retry_history(uuid,bigint,bigint,bigint,uuid,integer,bigint)
  OWNER TO fixture_retry_history_projection;
GRANT USAGE ON SCHEMA fixture_result TO history_reader;
GRANT EXECUTE ON FUNCTION fixture_result.retry_history(uuid,bigint,bigint,bigint,uuid,integer,bigint) TO history_reader;
COMMIT;
