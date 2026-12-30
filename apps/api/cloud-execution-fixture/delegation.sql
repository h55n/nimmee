CREATE TABLE fixture_access.identity_link(
  issuer text COLLATE "C" CHECK (issuer <> ''),
  external_subject text COLLATE "C" CHECK (external_subject <> ''),
  subject uuid NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  enabled boolean NOT NULL,
  PRIMARY KEY(issuer,external_subject));

CREATE TABLE fixture_access.delegation(
  issuer text COLLATE "C" NOT NULL,
  external_subject text COLLATE "C" NOT NULL,
  FOREIGN KEY(issuer,external_subject) REFERENCES fixture_access.identity_link,
  workspace uuid,
  subject uuid,
  device integer,
  routine uuid,
  worker uuid,
  link_revision bigint NOT NULL CHECK (link_revision > 0),
  member_revision bigint NOT NULL CHECK (member_revision > 0),
  device_revision bigint NOT NULL CHECK (device_revision > 0),
  epoch bigint NOT NULL,
  grant_revision bigint NOT NULL,
  revision bigint NOT NULL CHECK (revision > 0),
  expires_ms bigint NOT NULL CHECK (expires_ms > 0),
  maximum bigint NOT NULL CHECK (maximum >= 0),
  enabled boolean NOT NULL,
  PRIMARY KEY(workspace,subject,device,routine,worker),
  FOREIGN KEY(workspace,subject,device) REFERENCES fixture_access.device);

CREATE FUNCTION fixture_access.require_delegation(expected jsonb) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable'
    OR current_setting('transaction_read_only') <> 'off'
    OR jsonb_typeof(expected->'issuer') IS DISTINCT FROM 'string'
    OR jsonb_typeof(expected->'externalSubject') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'fixture_authority_denied';
  END IF;

  PERFORM 1 FROM fixture_access.identity_link
    WHERE issuer = expected->>'issuer'
      AND external_subject = expected->>'externalSubject'
      AND subject = (expected->>'subject')::uuid
      AND enabled AND revision = (expected->>'linkRevision')::bigint
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fixture_authority_denied';
  END IF;

  PERFORM 1 FROM fixture_access.delegation
    WHERE issuer = expected->>'issuer'
      AND external_subject = expected->>'externalSubject'
      AND workspace = (expected->>'workspace')::uuid
      AND subject = (expected->>'subject')::uuid
      AND device = (expected->>'device')::integer
      AND routine = (expected->>'routine')::uuid
      AND worker = (expected->>'worker')::uuid
      AND link_revision = (expected->>'linkRevision')::bigint
      AND member_revision = (expected->>'memberRevision')::bigint
      AND device_revision = (expected->>'deviceRevision')::bigint
      AND epoch = (expected->>'epoch')::bigint
      AND grant_revision = (expected->>'grantRevision')::bigint
      AND revision = (expected->>'delegationRevision')::bigint
      AND enabled
      AND (expected->>'nowMs')::bigint >= 0
      AND expires_ms > (expected->>'nowMs')::bigint
      AND (expected->>'maximum')::bigint BETWEEN 0 AND maximum
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'fixture_authority_denied';
  END IF;
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
  RAISE EXCEPTION 'fixture_authority_denied';
END;
$$;
REVOKE ALL ON FUNCTION fixture_access.require_delegation(jsonb) FROM PUBLIC;
