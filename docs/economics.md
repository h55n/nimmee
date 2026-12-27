# Metering v1 · planning assumptions in USD

|Plan|Monthly price|Credits/week|Credits/billing month|Browser minutes/month|Cloud agents|Concurrent cloud runs|Estimated direct cost at caps|
|---|---:|---:|---:|---:|---:|---:|---:|
|Free|0|100|400|120|1|1|0.44|
|Pro|19|2500|10000|1500|5|3|7.80|
|Max|49|7500|30000|4500|15|8|23|
|Ultra|99|16000|64000|9000|50|20|48|

Local agents have no count cap. All cloud tiers accept events around the clock. Suspend idle compute. Never promise always-running VMs. Browser example assumes $0.06/h plus 0.1 GB/h at $0.20/GB. Enforce both traffic and minute limits, disable residential proxy by default and require explicit paid opt-in. Infrastructure placeholders are $0.08/0.80/2/4 per month. Excludes taxes, FX, gateway, chargebacks, support, premium proxies, full desktops and channel fees. No margin guarantee. Reprice with real usage before selling. See [browser pricing](https://browser-use.com/cloud-browser).

1 credit represents 500 micro-USD of metered provider spend. Keep exact fractional credits internally in micro-USD, rounding up only once per provider charge. Example per million tokens at assumed peak [rates](https://api-docs.deepseek.com/quick_start/pricing) Flash $0.30/$1.20, Pro $1.32/$3.96. A 5k input + 500 output call costs 2100 or 8580 micro-USD. A 90/10 mix costs $0.2748 per 100 calls. Free covers about 72 such calls before other tools. Meter cached input, reasoning, OCR, audio seconds, images, video, retrieval and search separately. Version the rate table by currency, region, unit and effective instant. Refuse unpriced calls.

## Windows and resets

- Weekly allowance renews Monday 00:00 UTC. Billing month is [anchor, next anchor) from the subscription provider, or UTC calendar month on Free. Display both exact reset times in local time. Remaining included spend is the smaller balance. Weekly reset never restores the monthly pool. No rollover. Paid top-ups live separately with a receipt and never disappear at weekly reset.
- In one serializable transaction lock the workspace wallet and both windows, deduplicate by tenant/run/step/attempt, reserve worst-case cost including output and retries, then enqueue via outbox. Insufficient funds pause before invocation. Default additional spend zero. Require consent, a monthly cap and a positive prepaid balance for overage. No silent fallback to paid models.
- Settle by immutable provider receipt. Release unused holds. Preserve original window IDs across reset. Reconcile unknown outcomes against the provider before releasing. If provider overbills, quarantine the route and book excess to operator risk. New windows are independent rows. No destructive reset job. Disallow parallel budget races across agents. Browser leases reserve bounded slices with heartbeat and forced expiry.
- Upgrades add only the prorated entitlement delta after confirmed payment. Downgrades apply next renewal. Cancellation preserves paid access through term. Failed renewal freezes new paid spend. Refunds are compensating entries. Reconcile signed webhooks by event ID and fetch current subscription state for out-of-order delivery. Account reset never erases billing evidence.
- Usage card shows both bars, reset times, holds, agent breakdown, BYO costs, browser and traffic, receipt export and top-up confirmation. Alert at 70/90/100%. Free exhaustion retains local work and queues allowed deferred tasks with expiry. Limit active queue depth and event rates per account to prevent runaway cost.

## Payments and operations

For an eligible India merchant, evaluate [Razorpay](https://razorpay.com/pricing/) hosted checkout, recurring UPI mandates and international cards subject to activation. Abstract checkout, verify, refund and reconcile behind one adapter. Use a second provider only for approved markets. Never store card numbers or CVV. Show tax, currency, renewal terms, cancellation and refund policy before confirmation. Capture mandate revocations. Confirm export, invoicing and tax obligations with qualified advisers. No universal zero-fee assumption.

At 95k Free, 4k Pro, 1k Max the example costs $96,000/month ($41,800 + $31,200 + $23,000). Revenue $125,000 leaves $29,000 before omitted costs. Track weekly cohorts, p50/p95 calls per task, fraud, egress, paid conversion and contribution. A 10% cost increase leaves $19,400. Stop new free grants before exceeding a configured global subsidy ceiling. Honor existing commitments.
