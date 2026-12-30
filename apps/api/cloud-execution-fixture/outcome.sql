BEGIN;
CREATE SCHEMA fixture_result;
REVOKE ALL ON SCHEMA fixture_result FROM PUBLIC;

CREATE TABLE fixture_result.origin (
  workspace uuid NOT NULL,
  run_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  conversation uuid NOT NULL,
  mode text COLLATE "C" NOT NULL CHECK (mode IN ('full', 'silent-success')),
  PRIMARY KEY (workspace, run_id),
  FOREIGN KEY (workspace, run_id) REFERENCES cloud_queue.occurrence (workspace, run_id)
);

CREATE TABLE fixture_result.outcome (
  workspace uuid NOT NULL,
  run_id uuid NOT NULL,
  status text COLLATE "C" NOT NULL CHECK (status IN ('succeeded', 'failed')),
  summary text COLLATE "C" NOT NULL CHECK (octet_length(summary) BETWEEN 1 AND 1024),
  PRIMARY KEY (workspace, run_id),
  FOREIGN KEY (workspace, run_id) REFERENCES fixture_result.origin (workspace, run_id)
);

CREATE TABLE fixture_result.outbox (
  workspace uuid NOT NULL,
  run_id uuid NOT NULL,
  conversation uuid NOT NULL,
  message_id uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (workspace, run_id),
  UNIQUE (workspace, message_id),
  FOREIGN KEY (workspace, run_id) REFERENCES fixture_result.outcome (workspace, run_id)
);

CREATE FUNCTION fixture_result.finish(w uuid, principal uuid, job uuid, result text, detail text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  source cloud_queue.routine%ROWTYPE;
  accepted cloud_queue.occurrence%ROWTYPE;
  destination fixture_result.origin%ROWTYPE;
  prior fixture_result.outcome%ROWTYPE;
BEGIN
  IF current_user <> 'test_admin'
    OR current_setting('transaction_isolation') <> 'serializable'
    OR current_setting('transaction_read_only') <> 'off' THEN
    RAISE EXCEPTION 'fixture_outcome_denied';
  END IF;
  IF w IS NULL OR principal IS NULL OR job IS NULL
    OR result IS NULL OR result COLLATE "C" NOT IN ('succeeded', 'failed')
    OR detail IS NULL OR octet_length(detail) NOT BETWEEN 1 AND 1024 THEN
    RAISE EXCEPTION 'fixture_outcome_invalid';
  END IF;

  SELECT r.* INTO source
    FROM cloud_queue.routine AS r
    JOIN cloud_queue.occurrence AS o ON o.workspace = r.workspace AND o.routine_id = r.id
    WHERE r.workspace = w AND o.run_id = job AND r.owner_id = principal AND r.enabled
    FOR SHARE OF r;
  IF NOT FOUND THEN RAISE EXCEPTION 'fixture_outcome_denied'; END IF;

  SELECT o.* INTO accepted FROM cloud_queue.occurrence AS o
    WHERE o.workspace = w AND o.run_id = job AND o.routine_id = source.id
      AND o.accepted_at IS NOT NULL
      AND (o.owner_id, o.revision, o.grant_revision, o.authority_epoch)
        = (source.owner_id, source.revision, source.grant_revision, source.authority_epoch)
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fixture_outcome_denied'; END IF;

  SELECT b.* INTO destination FROM fixture_result.origin AS b
    WHERE b.workspace = w AND b.run_id = accepted.run_id AND b.owner_id = principal
    FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'fixture_outcome_denied'; END IF;

  INSERT INTO fixture_result.outcome (workspace, run_id, status, summary)
    VALUES (w, job, result, detail)
    ON CONFLICT (workspace, run_id) DO NOTHING;
  IF NOT FOUND THEN
    SELECT o.* INTO STRICT prior FROM fixture_result.outcome AS o
      WHERE o.workspace = w AND o.run_id = job;
    IF (prior.status COLLATE "C", prior.summary COLLATE "C")
        IS DISTINCT FROM (result COLLATE "C", detail COLLATE "C") THEN
      RAISE EXCEPTION 'fixture_outcome_conflict';
    END IF;
    RETURN job;
  END IF;

  IF destination.mode = 'full' OR result COLLATE "C" = 'failed' THEN
    INSERT INTO fixture_result.outbox (workspace, run_id, conversation)
      VALUES (w, job, destination.conversation);
  END IF;
  RETURN job;
END;
$$;
REVOKE ALL ON ALL TABLES IN SCHEMA fixture_result FROM PUBLIC;
REVOKE ALL ON FUNCTION fixture_result.finish(uuid, uuid, uuid, text, text) FROM PUBLIC;
COMMIT;
