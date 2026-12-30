"""Private disposable usage projection. No production database or browser-supplied scope."""
from datetime import date, datetime, timezone, timedelta
import json
import re
import subprocess

MAX_DAYS = 93
MAX_GROUPS = 100
# Explicit fixture-only provider labels; all others fail closed.
LABELS = {"synthetic": "Synthetic", "synthetic-secondary": "Synthetic secondary"}
DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}\Z")
SCOPE = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
DECIMAL = re.compile(r"(?:0|[1-9][0-9]{0,39})\Z")

class Unavailable(Exception):
    pass

def parse_range(start, end):
    try:
        if not DATE.fullmatch(start) or not DATE.fullmatch(end):
            raise ValueError()
        a, b = date.fromisoformat(start), date.fromisoformat(end)
        if not 1 <= (b-a).days <= MAX_DAYS:
            raise ValueError()
        return a.isoformat(), b.isoformat()
    except (TypeError, ValueError):
        raise Unavailable("Invalid report range") from None

def literal(value):
    # Only trusted fixed fixture identities and validated date strings reach SQL.
    if not isinstance(value, str) or not (SCOPE.fullmatch(value) or DATE.fullmatch(value)):
        raise Unavailable("Unavailable")
    return "'" + value + "'"

def report_sql(workspace, start, end, today):
    start, end = parse_range(start, end)
    if not SCOPE.fullmatch(workspace) or not DATE.fullmatch(today):
        raise Unavailable("Unavailable")
    date.fromisoformat(today)
    w, a, b, t = map(literal, (workspace,start,end,today))
    return f"""
BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY;
SET LOCAL ROLE usage_reader;
SET LOCAL nimmee.workspace_id={w};
SET LOCAL statement_timeout='5s';
SET LOCAL timezone='UTC';
WITH realized AS (
 SELECT provider_id, count(*)::text AS count,
   sum(included)::text AS included, sum(prepaid)::text AS prepaid,
   sum(operator_risk)::text AS risk, sum(reported)::text AS reported
 FROM nimmee_billing.settlement WHERE workspace_id={w}
   AND at >= {a}::date::timestamptz AND at < {b}::date::timestamptz
 GROUP BY provider_id ORDER BY provider_id LIMIT {MAX_GROUPS+1}
), reservations AS (
 SELECT provider_id, state, count(*)::text AS count, sum(max_cost)::text AS maximum,
   sum(included)::text AS included, sum(prepaid)::text AS prepaid
 FROM nimmee_billing.usage_hold WHERE workspace_id={w}
   AND created_at >= {a}::date::timestamptz AND created_at < {b}::date::timestamptz
   AND state IN ('held','unknown') GROUP BY provider_id,state
 ORDER BY provider_id,state LIMIT {MAX_GROUPS+1}
), current_wallet AS (
 SELECT prepaid_balance::text AS balance, prepaid_held::text AS held,
  (prepaid_balance-prepaid_held)::text AS available FROM nimmee_billing.wallet WHERE workspace_id={w}
), current_allowance AS (
 SELECT kind, starts_at::text AS starts, ends_at::text AS ends,
  included_limit::text AS included_limit,included_used::text AS included_used,
  included_held::text AS included_held,prepaid_limit::text AS prepaid_limit,
  prepaid_used::text AS prepaid_used,prepaid_held::text AS prepaid_held
 FROM nimmee_billing.allowance WHERE workspace_id={w}
  AND starts_at<={t}::date::timestamptz AND {t}::date::timestamptz<ends_at
 ORDER BY kind LIMIT 3
)
SELECT jsonb_build_object(
 'realized',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY provider_id) FROM realized x),'[]'::jsonb),
 'reservations',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY provider_id,state) FROM reservations x),'[]'::jsonb),
 'wallet',(SELECT to_jsonb(x) FROM current_wallet x),
 'allowances',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY kind) FROM current_allowance x),'[]'::jsonb));
COMMIT;
"""

def exact(raw, keys):
    if not isinstance(raw, dict) or set(raw) != set(keys):
        raise Unavailable("Unavailable")
    return raw

def amount(raw):
    if not isinstance(raw, str) or not DECIMAL.fullmatch(raw):
        raise Unavailable("Unavailable")
    return int(raw)

def sums(rows, keys):
    return {k:str(sum(amount(r[k]) for r in rows)) for k in keys}

def project(raw, start, end, today):
    exact(raw, ("realized","reservations","wallet","allowances"))
    realized, reservations = raw["realized"],raw["reservations"]
    if not all(isinstance(x,list) and len(x)<=MAX_GROUPS for x in (realized,reservations)):
        raise Unavailable("Unavailable")
    rr, hh = [], []
    for row in realized:
        exact(row, ("provider_id","count","included","prepaid","risk","reported"))
        provider = LABELS.get(row["provider_id"])
        if not provider or amount(row["count"]) < 1 or (
            sum(amount(row[k]) for k in ("included","prepaid","risk")) != amount(row["reported"])
        ):
            raise Unavailable("Unavailable")
        rr.append(dict(provider=provider, **{k:row[k] for k in ("count","included","prepaid","risk","reported")}))
    for row in reservations:
        exact(row, ("provider_id","state","count","included","prepaid","maximum"))
        provider = LABELS.get(row["provider_id"])
        if not provider or row["state"] not in ("held","unknown") or amount(row["count"]) < 1 or (
            sum(amount(row[k]) for k in ("included","prepaid")) != amount(row["maximum"])
        ):
            raise Unavailable("Unavailable")
        hh.append(dict(provider=provider, **{k:row[k] for k in ("state","count","included","prepaid","maximum")}))
    if len({r["provider"] for r in rr})!=len(rr) or len({(r["provider"],r["state"]) for r in hh})!=len(hh):
        raise Unavailable("Unavailable")
    wallet = exact(raw["wallet"], ("balance","held","available"))
    if amount(wallet["held"])+amount(wallet["available"])!=amount(wallet["balance"]):
        raise Unavailable("Unavailable")
    allowances = raw["allowances"]
    if not isinstance(allowances,list) or len(allowances)!=2:
        raise Unavailable("Unavailable")
    if {r.get("kind") for r in allowances} != {"week","month"}:
        raise Unavailable("Unavailable")
    for row in allowances:
        exact(row, ("kind","starts","ends","included_limit","included_used","included_held","prepaid_limit","prepaid_used","prepaid_held"))
        if not all(isinstance(row[k],str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?\+00",row[k]) for k in ("starts","ends")):
            raise Unavailable("Unavailable")
        try:
            starts,ends=(datetime.fromisoformat(row[k]) for k in ("starts","ends"))
            clock=datetime.fromisoformat(today).replace(tzinfo=timezone.utc)
            if not starts<=clock<ends or (row["kind"]=="week" and (starts.weekday()!=0 or (starts.hour,starts.minute,starts.second,starts.microsecond)!=(0,0,0,0) or ends-starts!=timedelta(days=7))):
                raise ValueError()
        except ValueError:
            raise Unavailable("Unavailable") from None
        for k in ("included","prepaid"):
            if amount(row[k+"_used"])+amount(row[k+"_held"])>amount(row[k+"_limit"]):
                raise Unavailable("Unavailable")
        if row["kind"]=="week" and any(amount(row[k]) for k in ("prepaid_limit","prepaid_used","prepaid_held")):
            raise Unavailable("Unavailable")
    return dict(start=start,end=end,asOf=today,realized=rr,reservations=hh,wallet=wallet,
        allowances=allowances,realizedTotal=sums(rr,("count","included","prepaid","risk","reported")),
        heldTotal=sums([r for r in hh if r["state"]=="held"],("count","included","prepaid","maximum")),
        unknownTotal=sums([r for r in hh if r["state"]=="unknown"],("count","included","prepaid","maximum")))

def query_report(cli, env, workspace, start, end, today):
    """cli/env are created only by the owning disposable harness; never from requests."""
    p = subprocess.run(cli, env=env, input=report_sql(workspace,start,end,today),
                       capture_output=True, encoding="utf-8", timeout=10)
    if p.returncode or len(p.stdout)>100_000:
        raise Unavailable("Unavailable")
    try:
        return project(json.loads(p.stdout),start,end,today)
    except (ValueError, TypeError, KeyError, AttributeError):
        raise Unavailable("Unavailable") from None
