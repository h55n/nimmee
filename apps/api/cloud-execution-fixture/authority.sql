CREATE FUNCTION fixture_access.require_enrollment(
  expected_workspace uuid, expected_subject uuid, expected_device integer,
  member_revision bigint, device_revision bigint
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable' THEN
    RAISE EXCEPTION 'fixture_authority_denied';
  END IF;

  PERFORM 1 FROM fixture_access.member
    WHERE workspace = expected_workspace AND subject = expected_subject
      AND enabled AND revision = member_revision
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fixture_authority_denied';
  END IF;

  PERFORM 1 FROM fixture_access.device
    WHERE workspace = expected_workspace AND subject = expected_subject
      AND device = expected_device AND active AND revision = device_revision
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fixture_authority_denied';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION fixture_access.require_enrollment(uuid,uuid,integer,bigint,bigint) FROM PUBLIC;
