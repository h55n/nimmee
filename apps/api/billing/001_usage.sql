-- Internal storage adapter, not a public API. Apply only to an empty disposable database for this PR.
BEGIN;
CREATE SCHEMA nimmee_billing;
REVOKE ALL ON SCHEMA nimmee_billing FROM PUBLIC;
SET LOCAL search_path TO nimmee_billing, pg_catalog;

DO $encoding$
BEGIN
  IF current_setting('server_encoding')<>'UTF8' THEN RAISE EXCEPTION 'utf8_required'; END IF;
END $encoding$;
CREATE DOMAIN ident AS text COLLATE "C"
  CHECK (char_length(VALUE) BETWEEN 1 AND 256 AND VALUE !~ U&'[\0001-\001F\007F]');
CREATE FUNCTION tuple_key(a text,b text,c text) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
  SELECT sha256(convert_to(a,'UTF8')||decode('00','hex')||
                convert_to(b,'UTF8')||decode('00','hex')||convert_to(c,'UTF8'))
$$;
CREATE DOMAIN amount AS bigint CHECK (VALUE BETWEEN 0 AND 999999999999999999);
CREATE TABLE wallet (
  workspace_id ident PRIMARY KEY, prepaid_balance amount NOT NULL DEFAULT 0, prepaid_held amount NOT NULL DEFAULT 0,
  allow_prepaid boolean NOT NULL DEFAULT false, CHECK (prepaid_held<=prepaid_balance)
);
CREATE TABLE allowance (
  workspace_id ident NOT NULL REFERENCES wallet(workspace_id), kind text NOT NULL CHECK(kind IN ('week','month')),
  id ident NOT NULL, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  included_limit amount NOT NULL, included_used amount NOT NULL DEFAULT 0, included_held amount NOT NULL DEFAULT 0,
  prepaid_limit amount NOT NULL DEFAULT 0, prepaid_used amount NOT NULL DEFAULT 0, prepaid_held amount NOT NULL DEFAULT 0,
  PRIMARY KEY(workspace_id,kind,id), UNIQUE(workspace_id,kind,starts_at),
  CHECK (ends_at>starts_at AND isfinite(starts_at) AND isfinite(ends_at)),
  CHECK (included_used+included_held<=included_limit AND prepaid_used+prepaid_held<=prepaid_limit),
  CHECK (kind<>'week' OR (starts_at AT TIME ZONE 'UTC'=date_trunc('week',starts_at AT TIME ZONE 'UTC')
    AND extract(epoch FROM ends_at-starts_at)=604800 AND prepaid_limit=0))
);
CREATE TABLE rate (
  workspace_id ident NOT NULL REFERENCES wallet(workspace_id), route_id ident NOT NULL, revision ident NOT NULL,
  provider_id ident NOT NULL, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  row_key bytea GENERATED ALWAYS AS (tuple_key(workspace_id,route_id,revision)) STORED,
  PRIMARY KEY(workspace_id,row_key), CHECK (ends_at>starts_at)
);
CREATE TABLE usage_hold (
  workspace_id ident NOT NULL REFERENCES wallet(workspace_id), id ident NOT NULL, run_id ident NOT NULL,
  step_id ident NOT NULL, attempt integer NOT NULL CHECK(attempt>=1), route_id ident NOT NULL, rate_revision ident NOT NULL,
  provider_id ident NOT NULL, account_id ident NOT NULL, max_cost amount NOT NULL,
  included amount NOT NULL, prepaid amount NOT NULL, created_at timestamptz NOT NULL,
  week_kind text NOT NULL DEFAULT 'week' CHECK(week_kind='week'), week_id ident NOT NULL,
  month_kind text NOT NULL DEFAULT 'month' CHECK(month_kind='month'), month_id ident NOT NULL,
  state text NOT NULL CHECK(state IN ('held','unknown','settled','cancelled')),
  logical_key bytea GENERATED ALWAYS AS (tuple_key(workspace_id,run_id,step_id)) STORED,
  pricing_key bytea GENERATED ALWAYS AS (tuple_key(workspace_id,route_id,rate_revision)) STORED,
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,logical_key,attempt),
  FOREIGN KEY(workspace_id,week_kind,week_id) REFERENCES allowance(workspace_id,kind,id),
  FOREIGN KEY(workspace_id,month_kind,month_id) REFERENCES allowance(workspace_id,kind,id),
  FOREIGN KEY(workspace_id,pricing_key) REFERENCES rate(workspace_id,row_key),
  CHECK (max_cost=included+prepaid)
);
CREATE TABLE dispatch_outbox (
  workspace_id ident NOT NULL, hold_id ident NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,hold_id), FOREIGN KEY(workspace_id,hold_id) REFERENCES usage_hold(workspace_id,id)
);
CREATE TABLE charge_binding (
  workspace_id ident NOT NULL, hold_id ident NOT NULL,
  provider_id ident NOT NULL, account_id ident NOT NULL, receipt_id ident NOT NULL,
  reported amount NOT NULL,
  charge_key bytea GENERATED ALWAYS AS (tuple_key(provider_id,account_id,receipt_id)) STORED,
  PRIMARY KEY(charge_key), UNIQUE(workspace_id,hold_id), UNIQUE(workspace_id,hold_id,charge_key),
  FOREIGN KEY(workspace_id,hold_id) REFERENCES usage_hold(workspace_id,id)
);
CREATE TABLE settlement (
  workspace_id ident NOT NULL, provider_id ident NOT NULL, account_id ident NOT NULL, receipt_id ident NOT NULL,
  hold_id ident NOT NULL, reported amount NOT NULL, included amount NOT NULL, prepaid amount NOT NULL,
  operator_risk amount NOT NULL, at timestamptz NOT NULL,
  charge_key bytea GENERATED ALWAYS AS (tuple_key(provider_id,account_id,receipt_id)) STORED,
  PRIMARY KEY(workspace_id,hold_id),
  FOREIGN KEY(workspace_id,hold_id,charge_key) REFERENCES charge_binding(workspace_id,hold_id,charge_key),
  CHECK(reported=included+prepaid+operator_risk)
);
CREATE FUNCTION protect_settlement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'immutable_ledger'; END $$;
CREATE TRIGGER immutable_receipt BEFORE UPDATE OR DELETE ON settlement
FOR EACH ROW EXECUTE FUNCTION protect_settlement();
CREATE TRIGGER immutable_charge_binding BEFORE UPDATE OR DELETE ON charge_binding
FOR EACH ROW EXECUTE FUNCTION protect_settlement();
CREATE TABLE quarantined_route (
  workspace_id ident NOT NULL, route_id ident NOT NULL, hold_id ident NOT NULL,
  PRIMARY KEY(workspace_id,route_id), FOREIGN KEY(workspace_id,hold_id) REFERENCES usage_hold(workspace_id,id)
);
-- The application sets this context transaction-locally after authenticating membership.
-- GUC values are NOT authentication; never give a browser or untrusted client a DB login.
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wallet','allowance','rate','usage_hold','dispatch_outbox','charge_binding','settlement','quarantined_route'] LOOP
    EXECUTE format('ALTER TABLE nimmee_billing.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE nimmee_billing.%I FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY workspace_policy ON nimmee_billing.%I USING (workspace_id = nullif(current_setting(''nimmee.workspace_id'',true),'''')) WITH CHECK (workspace_id = nullif(current_setting(''nimmee.workspace_id'',true),''''))',t);
  END LOOP;
END $rls$;

CREATE FUNCTION require_context() RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=nullif(current_setting('nimmee.workspace_id',true),'');
BEGIN
  IF w IS NULL THEN RAISE EXCEPTION 'missing_workspace'; END IF;
  IF current_setting('transaction_isolation')<>'serializable' THEN RAISE EXCEPTION 'serializable_required'; END IF;
  RETURN w;
END $$;

-- p_at and maximum cost are supplied ONLY by the trusted authority clock and price calculator.
CREATE FUNCTION reserve(p_id ident,p_run ident,p_step ident,p_attempt integer,p_route ident,p_rate ident,
                        p_provider ident,p_account ident,p_max amount,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); cash wallet%ROWTYPE; wk allowance%ROWTYPE; mo allowance%ROWTYPE;
        old usage_hold%ROWTYPE; inc bigint; extra bigint;
BEGIN
  IF num_nulls(p_id,p_run,p_step,p_attempt,p_route,p_rate,p_provider,p_account,p_max,p_at)>0
      OR p_attempt<1 OR NOT isfinite(p_at) THEN RAISE EXCEPTION 'invalid_reservation'; END IF;
  SELECT * INTO STRICT cash FROM wallet WHERE workspace_id=w FOR UPDATE;
  SELECT * INTO old FROM usage_hold
    WHERE workspace_id=w AND logical_key=tuple_key(w,p_run,p_step) AND attempt=p_attempt;
  IF FOUND THEN
    IF (old.run_id,old.step_id,old.id,old.route_id,old.rate_revision,old.provider_id,old.account_id,old.max_cost)
       IS DISTINCT FROM (p_run,p_step,p_id,p_route,p_rate,p_provider,p_account,p_max)
       THEN RAISE EXCEPTION 'key_reused'; END IF;
    -- Returning a receipt does not enqueue another dispatch or reopen an unknown effect.
    RETURN jsonb_build_object('id',old.id,'state',old.state,'included',old.included::text,'prepaid',old.prepaid::text,'replay',true);
  END IF;
  IF EXISTS(SELECT 1 FROM usage_hold WHERE workspace_id=w AND id=p_id) THEN RAISE EXCEPTION 'key_reused'; END IF;
  IF EXISTS(SELECT 1 FROM quarantined_route WHERE workspace_id=w AND route_id=p_route) THEN RAISE EXCEPTION 'route_quarantined'; END IF;
  IF NOT EXISTS(SELECT 1 FROM rate WHERE workspace_id=w AND row_key=tuple_key(w,p_route,p_rate)
      AND route_id=p_route AND revision=p_rate AND provider_id=p_provider AND starts_at<=p_at AND p_at<ends_at)
      THEN RAISE EXCEPTION 'unpriced_route'; END IF;
  BEGIN
    -- STRICT fails closed for missing OR overlapping windows. Stable order: wallet, week, month.
    SELECT * INTO STRICT wk FROM allowance WHERE workspace_id=w AND kind='week' AND starts_at<=p_at AND p_at<ends_at FOR UPDATE;
    SELECT * INTO STRICT mo FROM allowance WHERE workspace_id=w AND kind='month' AND starts_at<=p_at AND p_at<ends_at FOR UPDATE;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RAISE EXCEPTION 'invalid_allowance_windows';
  END;
  inc:=least(p_max, wk.included_limit-wk.included_used-wk.included_held,
                     mo.included_limit-mo.included_used-mo.included_held);
  extra:=p_max-inc;
  IF extra>0 AND (NOT cash.allow_prepaid OR cash.prepaid_balance-cash.prepaid_held<extra
      OR mo.prepaid_limit-mo.prepaid_used-mo.prepaid_held<extra) THEN RAISE EXCEPTION 'insufficient_funds'; END IF;
  UPDATE allowance SET included_held=included_held+inc WHERE workspace_id=w AND kind='week' AND id=wk.id;
  UPDATE allowance SET included_held=included_held+inc,prepaid_held=prepaid_held+extra WHERE workspace_id=w AND kind='month' AND id=mo.id;
  UPDATE wallet SET prepaid_held=prepaid_held+extra WHERE workspace_id=w;
  INSERT INTO usage_hold(workspace_id,id,run_id,step_id,attempt,route_id,rate_revision,provider_id,account_id,max_cost,
    included,prepaid,created_at,week_id,month_id,state)
    VALUES(w,p_id,p_run,p_step,p_attempt,p_route,p_rate,p_provider,p_account,p_max,inc,extra,p_at,wk.id,mo.id,'held');
  INSERT INTO dispatch_outbox VALUES(w,p_id,p_at);
  RETURN jsonb_build_object('id',p_id,'state','held','included',inc::text,'prepaid',extra::text,'replay',false);
END $$;

CREATE FUNCTION mark_unknown(p_id ident) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); result text;
BEGIN
  PERFORM 1 FROM wallet WHERE workspace_id=w FOR UPDATE;
  UPDATE usage_hold SET state='unknown' WHERE workspace_id=w AND id=p_id AND state IN ('held','unknown') RETURNING state INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'hold_not_open'; END IF; RETURN result;
END $$;

CREATE FUNCTION bind_charge(p_id ident,p_provider ident,p_account ident,p_receipt ident,p_actual amount) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); prior charge_binding%ROWTYPE;
BEGIN
  IF num_nulls(p_id,p_provider,p_account,p_receipt,p_actual)>0 THEN RAISE EXCEPTION 'charge_binding_rejected'; END IF;
  SELECT * INTO prior FROM charge_binding WHERE workspace_id=w AND hold_id=p_id;
  IF FOUND THEN
    IF (prior.provider_id,prior.account_id,prior.receipt_id,prior.reported)
        IS DISTINCT FROM (p_provider,p_account,p_receipt,p_actual) THEN RAISE EXCEPTION 'charge_binding_rejected'; END IF;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM usage_hold WHERE workspace_id=w AND id=p_id AND
      provider_id=p_provider AND account_id=p_account AND state IN ('held','unknown')) THEN
    RAISE EXCEPTION 'charge_binding_rejected';
  END IF;
  INSERT INTO charge_binding(workspace_id,hold_id,provider_id,account_id,receipt_id,reported)
    VALUES(w,p_id,p_provider,p_account,p_receipt,p_actual) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'charge_binding_rejected'; END IF;
END $$;

CREATE FUNCTION settle(p_id ident,p_provider ident,p_account ident,p_receipt ident,p_actual amount,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); h usage_hold%ROWTYPE; old settlement%ROWTYPE; inc bigint; extra bigint; risk bigint;
BEGIN
  IF num_nulls(p_id,p_provider,p_account,p_receipt,p_actual,p_at)>0 OR NOT isfinite(p_at) THEN RAISE EXCEPTION 'invalid_settlement'; END IF;
  PERFORM 1 FROM wallet WHERE workspace_id=w FOR UPDATE;
  SELECT * INTO h FROM usage_hold WHERE workspace_id=w AND id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'hold_not_found'; END IF;
  IF h.provider_id<>p_provider OR h.account_id<>p_account THEN RAISE EXCEPTION 'receipt_scope_mismatch'; END IF;
  SELECT * INTO old FROM settlement WHERE workspace_id=w AND hold_id=p_id;
  IF FOUND THEN
    IF old.receipt_id<>p_receipt THEN RAISE EXCEPTION 'already_settled'; END IF;
    IF old.reported<>p_actual THEN RAISE EXCEPTION 'receipt_reused'; END IF;
    RETURN jsonb_build_object('id',p_id,'included',old.included::text,'prepaid',old.prepaid::text,'operatorRisk',old.operator_risk::text,'replay',true);
  END IF;
  IF h.state='settled' THEN RAISE EXCEPTION 'already_settled'; END IF;
  IF NOT EXISTS (SELECT 1 FROM charge_binding WHERE workspace_id=w AND hold_id=p_id AND
      charge_key=tuple_key(p_provider,p_account,p_receipt) AND provider_id=p_provider AND account_id=p_account AND
      receipt_id=p_receipt AND reported=p_actual) THEN RAISE EXCEPTION 'receipt_unbound'; END IF;
  inc:=least(h.included,p_actual); extra:=least(h.prepaid,p_actual-inc); risk:=p_actual-inc-extra;
  -- Release the whole original hold, book actual spend against that SAME week/month.
  UPDATE allowance SET included_held=included_held-h.included,included_used=included_used+inc
    WHERE workspace_id=w AND kind='week' AND id=h.week_id;
  UPDATE allowance SET included_held=included_held-h.included,included_used=included_used+inc,
      prepaid_held=prepaid_held-h.prepaid,prepaid_used=prepaid_used+extra WHERE workspace_id=w AND kind='month' AND id=h.month_id;
  UPDATE wallet SET prepaid_held=prepaid_held-h.prepaid,prepaid_balance=prepaid_balance-extra WHERE workspace_id=w;
  INSERT INTO settlement(workspace_id,provider_id,account_id,receipt_id,hold_id,reported,included,prepaid,operator_risk,at)
    VALUES(w,p_provider,p_account,p_receipt,p_id,p_actual,inc,extra,risk,p_at);
  IF risk>0 THEN INSERT INTO quarantined_route VALUES(w,h.route_id,h.id) ON CONFLICT DO NOTHING; END IF;
  UPDATE usage_hold SET state='settled' WHERE workspace_id=w AND id=p_id;
  RETURN jsonb_build_object('id',p_id,'included',inc::text,'prepaid',extra::text,'operatorRisk',risk::text,'replay',false);
END $$;

CREATE FUNCTION take_synthetic(p_id ident,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); h usage_hold%ROWTYPE; consent boolean;
BEGIN
  SELECT allow_prepaid INTO consent FROM wallet WHERE workspace_id=w FOR UPDATE;
  SELECT u.* INTO h FROM usage_hold u JOIN dispatch_outbox o
    ON (o.workspace_id,o.hold_id)=(u.workspace_id,u.id)
    WHERE u.workspace_id=w AND u.id=p_id AND u.provider_id='synthetic' FOR UPDATE OF u;
  IF NOT FOUND THEN RAISE EXCEPTION 'dispatch_unavailable'; END IF;
  IF h.state<>'held' THEN RETURN jsonb_build_object('dispatch',false,'state',h.state); END IF;
  IF p_at IS NULL OR NOT isfinite(p_at) OR p_at<h.created_at OR (h.prepaid>0 AND NOT consent)
    OR EXISTS(SELECT FROM charge_binding WHERE workspace_id=w AND hold_id=p_id)
    OR EXISTS(SELECT FROM quarantined_route WHERE workspace_id=w AND route_id=h.route_id)
    OR NOT EXISTS(SELECT FROM rate WHERE workspace_id=w AND row_key=h.pricing_key
      AND route_id=h.route_id AND revision=h.rate_revision AND provider_id=h.provider_id
      AND starts_at<=p_at AND p_at<ends_at)
    OR (SELECT count(*) FROM allowance WHERE workspace_id=w AND starts_at<=p_at AND p_at<ends_at)<>2
    OR (SELECT count(*) FROM allowance WHERE workspace_id=w AND starts_at<=p_at AND p_at<ends_at
      AND ((kind='week' AND id=h.week_id) OR (kind='month' AND id=h.month_id)))<>2
    THEN RAISE EXCEPTION 'dispatch_unavailable'; END IF;
  UPDATE usage_hold SET state='unknown' WHERE workspace_id=w AND id=p_id;
  RETURN jsonb_build_object('dispatch',true,'state','unknown','hold',h.id,'workspace',w,
    'run',h.run_id,'step',h.step_id,'attempt',h.attempt,'provider',h.provider_id,
    'account',h.account_id,'route',h.route_id,'revision',h.rate_revision,'maximum',h.max_cost::text);
END $$;

CREATE FUNCTION cancel_pending(p_id ident) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); h usage_hold%ROWTYPE;
BEGIN
  PERFORM 1 FROM wallet WHERE workspace_id=w FOR UPDATE;
  SELECT * INTO h FROM usage_hold WHERE workspace_id=w AND id=p_id AND provider_id='synthetic' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'cancel_unavailable'; END IF;
  IF h.state='cancelled' THEN RETURN h.state; END IF;
  IF h.state<>'held' OR EXISTS(SELECT FROM charge_binding WHERE workspace_id=w AND hold_id=p_id)
    THEN RAISE EXCEPTION 'cancel_unavailable'; END IF;
  UPDATE allowance SET included_held=included_held-h.included
    WHERE workspace_id=w AND kind='week' AND id=h.week_id;
  UPDATE allowance SET included_held=included_held-h.included, prepaid_held=prepaid_held-h.prepaid
    WHERE workspace_id=w AND kind='month' AND id=h.month_id;
  UPDATE wallet SET prepaid_held=prepaid_held-h.prepaid WHERE workspace_id=w;
  UPDATE usage_hold SET state='cancelled' WHERE workspace_id=w AND id=p_id;
  RETURN 'cancelled';
END $$;

CREATE FUNCTION reconcile_bound(p_id ident,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); b charge_binding%ROWTYPE;
BEGIN
  SELECT c.* INTO b FROM charge_binding c JOIN usage_hold h
    ON (c.workspace_id,c.hold_id)=(h.workspace_id,h.id)
    WHERE c.workspace_id=w AND c.hold_id=p_id AND h.state IN ('unknown','settled')
      AND h.provider_id='synthetic' AND h.created_at<=p_at;
  IF NOT FOUND THEN RAISE EXCEPTION 'reconciliation_pending'; END IF;
  RETURN settle(p_id,b.provider_id,b.account_id,b.receipt_id,b.reported,p_at);
END $$;

CREATE INDEX synthetic_recovery_queue ON usage_hold(workspace_id,created_at,id)
  WHERE provider_id='synthetic' AND state='unknown';

CREATE FUNCTION reconcile_next(p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); pending ident;
BEGIN
  IF p_at IS NULL OR NOT isfinite(p_at) THEN RAISE EXCEPTION 'invalid_recovery_clock'; END IF;
  PERFORM 1 FROM wallet WHERE workspace_id=w FOR UPDATE;
  SELECT h.id INTO pending FROM usage_hold h
    JOIN charge_binding c ON (c.workspace_id,c.hold_id)=(h.workspace_id,h.id)
    WHERE h.workspace_id=w AND h.state='unknown' AND h.provider_id='synthetic'
      AND h.created_at<=p_at ORDER BY h.created_at,h.id LIMIT 1 FOR UPDATE OF h;
  IF NOT FOUND THEN RETURN jsonb_build_object('recovered',false); END IF;
  RETURN jsonb_build_object('recovered',true,'settlement',reconcile_bound(pending,p_at));
END $$;

-- No callable PUBLIC interfaces. Deployment roles and any RLS/service-proxy decisions need separate review.
REVOKE ALL ON ALL TABLES IN SCHEMA nimmee_billing FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nimmee_billing FROM PUBLIC;
COMMIT;
