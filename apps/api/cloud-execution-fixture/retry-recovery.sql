CREATE FUNCTION fixture_result.require_child_recovery(
  w uuid, actor uuid, routine_arg uuid, epoch_arg bigint, revision_arg bigint, grant_arg bigint, child_arg uuid
) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
  IF current_user <> 'test_admin' OR current_setting('transaction_isolation') <> 'serializable'
     OR current_setting('transaction_read_only') <> 'off' THEN RAISE EXCEPTION 'fixture_authority_denied'; END IF;
  PERFORM 1 FROM fixture_result.retry l
    JOIN fixture_result.retry_claim c USING(workspace,child)
    JOIN cloud_queue.occurrence o ON o.workspace=l.workspace AND o.run_id=l.parent
    JOIN cloud_queue.routine r ON r.workspace=o.workspace AND r.id=o.routine_id
    JOIN nimmee_billing.scheduled_step s ON s.workspace_id=w::text AND s.command=c.command
      AND s.hold_id='retry-'||child_arg::text
    JOIN nimmee_billing.usage_hold h ON h.workspace_id=s.workspace_id AND h.id=s.hold_id
    WHERE l.workspace=w AND l.principal=actor AND l.child=child_arg AND c.admitted
      AND r.id=routine_arg AND r.enabled AND r.owner_id=actor AND o.owner_id=actor AND o.accepted_at IS NOT NULL
      AND (r.authority_epoch,r.revision,r.grant_revision)=(epoch_arg,revision_arg,grant_arg)
      AND (o.authority_epoch,o.revision,o.grant_revision)=(epoch_arg,revision_arg,grant_arg)
      AND c.command->>'workspace'=w::text AND c.command->>'run'=child_arg::text AND c.command->>'hold'=h.id
      AND h.run_id=child_arg::text AND h.step_id=c.command->>'step' AND h.attempt=1
      AND h.provider_id='synthetic' AND h.state IN ('unknown','settled')
    FOR SHARE OF l,c,o,r,s,h;
  IF NOT FOUND THEN RAISE EXCEPTION 'fixture_authority_denied'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION fixture_result.require_child_recovery(uuid,uuid,uuid,bigint,bigint,bigint,uuid) FROM PUBLIC;
