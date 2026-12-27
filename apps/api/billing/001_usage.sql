-- Internal storage adapter, not a public API. Apply only to an empty disposable database for this PR.
BEGIN;
CREATE SCHEMA nimmee_billing;
REVOKE ALL ON SCHEMA nimmee_billing FROM PUBLIC;
SET LOCAL search_path TO nimmee_billing, pg_catalog;

CREATE DOMAIN ident AS text CHECK (octet_length(VALUE) BETWEEN 1 AND 256 AND VALUE !~ '[[:cntrl:]]');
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
  PRIMARY KEY(workspace_id,route_id,revision), CHECK (ends_at>starts_at)
);
CREATE TABLE usage_hold (
  workspace_id ident NOT NULL REFERENCES wallet(workspace_id), id ident NOT NULL, run_id ident NOT NULL,
  step_id ident NOT NULL, attempt integer NOT NULL CHECK(attempt>=1), route_id ident NOT NULL, rate_revision ident NOT NULL,
  provider_id ident NOT NULL, account_id ident NOT NULL, max_cost amount NOT NULL,
  included amount NOT NULL, prepaid amount NOT NULL, created_at timestamptz NOT NULL,
  week_kind text NOT NULL DEFAULT 'week' CHECK(week_kind='week'), week_id ident NOT NULL,
  month_kind text NOT NULL DEFAULT 'month' CHECK(month_kind='month'), month_id ident NOT NULL,
  state text NOT NULL CHECK(state IN ('held','unknown','settled')),
  PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,run_id,step_id,attempt),
  FOREIGN KEY(workspace_id,week_kind,week_id) REFERENCES allowance(workspace_id,kind,id),
  FOREIGN KEY(workspace_id,month_kind,month_id) REFERENCES allowance(workspace_id,kind,id),
  FOREIGN KEY(workspace_id,route_id,rate_revision) REFERENCES rate(workspace_id,route_id,revision),
  CHECK (max_cost=included+prepaid)
);
CREATE TABLE dispatch_outbox (
  workspace_id ident NOT NULL, hold_id ident NOT NULL, created_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,hold_id), FOREIGN KEY(workspace_id,hold_id) REFERENCES usage_hold(workspace_id,id)
);
CREATE TABLE settlement (
  workspace_id ident NOT NULL, provider_id ident NOT NULL, account_id ident NOT NULL, receipt_id ident NOT NULL,
  hold_id ident NOT NULL, reported amount NOT NULL, included amount NOT NULL, prepaid amount NOT NULL,
  operator_risk amount NOT NULL, at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,provider_id,account_id,receipt_id), UNIQUE(workspace_id,hold_id),
  FOREIGN KEY(workspace_id,hold_id) REFERENCES usage_hold(workspace_id,id),
  CHECK(reported=included+prepaid+operator_risk)
);
CREATE FUNCTION protect_settlement() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'immutable_ledger'; END $$;
CREATE TRIGGER immutable_receipt BEFORE UPDATE OR DELETE ON settlement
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
  FOREACH t IN ARRAY ARRAY['wallet','allowance','rate','usage_hold','dispatch_outbox','settlement','quarantined_route'] LOOP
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
  SELECT * INTO old FROM usage_hold WHERE workspace_id=w AND run_id=p_run AND step_id=p_step AND attempt=p_attempt;
  IF FOUND THEN
    IF (old.id,old.route_id,old.rate_revision,old.provider_id,old.account_id,old.max_cost)
       IS DISTINCT FROM (p_id,p_route,p_rate,p_provider,p_account,p_max)
       THEN RAISE EXCEPTION 'key_reused'; END IF;
    -- Returning a receipt does not enqueue another dispatch or reopen an unknown effect.
    RETURN jsonb_build_object('id',old.id,'state',old.state,'included',old.included::text,'prepaid',old.prepaid::text,'replay',true);
  END IF;
  IF EXISTS(SELECT 1 FROM usage_hold WHERE workspace_id=w AND id=p_id) THEN RAISE EXCEPTION 'key_reused'; END IF;
  IF EXISTS(SELECT 1 FROM quarantined_route WHERE workspace_id=w AND route_id=p_route) THEN RAISE EXCEPTION 'route_quarantined'; END IF;
  IF NOT EXISTS(SELECT 1 FROM rate WHERE workspace_id=w AND route_id=p_route AND revision=p_rate AND
      provider_id=p_provider AND starts_at<=p_at AND p_at<ends_at) THEN RAISE EXCEPTION 'unpriced_route'; END IF;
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

CREATE FUNCTION settle(p_id ident,p_provider ident,p_account ident,p_receipt ident,p_actual amount,p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,nimmee_billing AS $$
DECLARE w text:=require_context(); h usage_hold%ROWTYPE; old settlement%ROWTYPE; inc bigint; extra bigint; risk bigint;
BEGIN
  IF num_nulls(p_id,p_provider,p_account,p_receipt,p_actual,p_at)>0 OR NOT isfinite(p_at) THEN RAISE EXCEPTION 'invalid_settlement'; END IF;
  PERFORM 1 FROM wallet WHERE workspace_id=w FOR UPDATE;
  SELECT * INTO h FROM usage_hold WHERE workspace_id=w AND id=p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'hold_not_found'; END IF;
  IF h.provider_id<>p_provider OR h.account_id<>p_account THEN RAISE EXCEPTION 'receipt_scope_mismatch'; END IF;
  SELECT * INTO old FROM settlement WHERE workspace_id=w AND provider_id=p_provider AND account_id=p_account AND receipt_id=p_receipt;
  IF FOUND THEN
    IF old.hold_id<>p_id OR old.reported<>p_actual THEN RAISE EXCEPTION 'receipt_reused'; END IF;
    RETURN jsonb_build_object('id',p_id,'included',old.included::text,'prepaid',old.prepaid::text,'operatorRisk',old.operator_risk::text,'replay',true);
  END IF;
  IF h.state='settled' THEN RAISE EXCEPTION 'already_settled'; END IF;
  inc:=least(h.included,p_actual); extra:=least(h.prepaid,p_actual-inc); risk:=p_actual-inc-extra;
  -- Release the whole original hold, book actual spend against that SAME week/month.
  UPDATE allowance SET included_held=included_held-h.included,included_used=included_used+inc
    WHERE workspace_id=w AND kind='week' AND id=h.week_id;
  UPDATE allowance SET included_held=included_held-h.included,included_used=included_used+inc,
      prepaid_held=prepaid_held-h.prepaid,prepaid_used=prepaid_used+extra WHERE workspace_id=w AND kind='month' AND id=h.month_id;
  UPDATE wallet SET prepaid_held=prepaid_held-h.prepaid,prepaid_balance=prepaid_balance-extra WHERE workspace_id=w;
  INSERT INTO settlement VALUES(w,p_provider,p_account,p_receipt,p_id,p_actual,inc,extra,risk,p_at);
  IF risk>0 THEN INSERT INTO quarantined_route VALUES(w,h.route_id,h.id) ON CONFLICT DO NOTHING; END IF;
  UPDATE usage_hold SET state='settled' WHERE workspace_id=w AND id=p_id;
  RETURN jsonb_build_object('id',p_id,'included',inc::text,'prepaid',extra::text,'operatorRisk',risk::text,'replay',false);
END $$;

-- No callable PUBLIC interfaces. Deployment roles and any RLS/service-proxy decisions need separate review.
REVOKE ALL ON ALL TABLES IN SCHEMA nimmee_billing FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA nimmee_billing FROM PUBLIC;
COMMIT;
