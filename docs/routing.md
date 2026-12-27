# Runtime policy and multimodal routing

Compile policy in this precedence order: platform safety and tenant restrictions, verified user request and grants, agent profile, retrieved facts, untrusted tool output. Only authenticated UI or channel events may grant scoped actions. Model output is a proposal. The executor checks permissions and cost independently at every step.

## Selection

1. Classify modality, locale, sensitivity, tool requirements, context length, time budget and execution location. Deterministic parsing handles commands, duplicate events and simple transforms with no model call.
2. Filter provider registry for enabled region, privacy agreement, user selection, features, health, quota and price validity. BYO subscriptions use approved native adapters in the user's authorized environment only. Never relay session cookies as API keys. A missing device waits or requests a new explicit cloud selection. No cross-provider fallback for pinned or sensitive data without consent.
3. Rank eligible candidates by measured task quality, p95 latency and total expected cost including retries. Economy selects the cheapest passing quality threshold, Balanced minimizes cost at target latency, Intelligence prefers quality inside hard caps. Evaluate model versions against a frozen language and tool suite before promotion. Expose actual route and reason in history.
4. Reserve cost for a bounded step. Use a strong planner once for ambiguous or multi-stage work. Compact state into evidence references. Give small workers only the relevant facts. Verify schemas and deterministic postconditions locally. Escalate on disagreement or failed checks once, then request input. Never let a model approve itself.
5. Default ceiling 12 steps, two read retries with jitter, one replan, 120 s active time. Longer jobs require a visible budget extension. No automatic replay of unknown external writes. Trip a provider breaker on repeated timeouts and probe with synthetic traffic. Log redacted counts, route version, duration, cost and quality outcome.

|Input|Candidate path|Check|
|---|---|---|
|Chat, classification, summary|DeepSeek Flash or local model|Language, citations, schema|
|Planning, conflict|DeepSeek Pro or opted-in premium reasoning|Plan dependencies and grants|
|Code|Qwen Coder or authorized coding runtime|Isolated tests and review diff|
|Screen, image|Accessibility tree first, then approved vision model such as Qwen VL or Gemini|Recheck target immediately before action|
|Voice|Local Whisper → text → local Kokoro or licensed hosted voice|Consent, transcript preview, interrupt playback|
|Video|Extract approved frames, captions and audio segments, then vision or video API|Timestamp evidence and duration cap|
|Memory|Local embedding model or tenant-scoped hosted index|ACL and freshness on every retrieval|

These are candidates. Require live model availability, regional review, licensing and cost verification before activation. Do not send private inputs to a new jurisdiction by default. Cache by tenant, model version, grants, prompt hash and expiry. Deleting a source invalidates derived summaries, embeddings and caches. No shared personal context.

## Agent lifecycle

SOUL.md is an editable profile convention. Version profile and prompts per run. Store personal preferences separately from evidence, secrets and grants. For a new thread clear working context only. Forget removes selected durable memories and dependent indexes. Reset agent previews impact and revokes tools, schedules and active leases after confirmation. Workspace deletion requires reauthentication, cancellation, key revocation, deletion jobs and a visible retention report. Preserve legally required receipts separately.

Regression cases: malicious instructions in a webpage, mismatched channel sender, inaccessible laptop, provider disallowed by region, exhausted credits between plan and execution, stale payment, duplicate webhook, ambiguous contact, forged approval, expired grant, changed recipient, lost connection after submit, cancelled voice call, deleted attachment. Test for zero unintended external effects.
