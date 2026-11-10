# Milestones 7C + 7D — controlled operation, offline certification

This implementation does not authorize a paid call. Default invocation runs
offline certification and exits. No production accounting store, prospective
exception, live ticket or credential is created by certification.

## Execution path

The existing catalog/BrowserOwner, session coordinator, deterministic harness,
SQLite, installed Hermes AIAgent, SDK, independent request gate and credential
forwarder remain the only execution path. Hermes is pinned to
`eb8d21f482142c236550762ebdb5df4004c39696`.

`DiagnosticScope` is an immutable restriction of the existing policy. It binds
the session, operation, active request frame and catalog version. It offers only
`crystallography_v1@1/hint:H1`. The adapter and harness recheck the binding and
the exact canonical action/diagnosis inside the write transaction. Other hints
are rejected, never converted into H1. Ordinary domain policy is unchanged.

The installed SDK endpoint serializer previews the exact body with an in-memory
transport and socket denial. The actual AIAgent's HTTP bytes must match it at
the gate. Body limit 2,560 bytes, completion limit 1,024 including reasoning,
explicit low, required single tool and non-streaming are unchanged. A fresh
closed context contains public production, operational instructions and the
authorized canonical choice, with no source, gold values or verifier internals.

All provider prose, reasoning, errors, tool data and callbacks remain private.
Only harness-accepted canonical instructions and fixed statuses reach the UI.

## Session and local approval

An incorrect supported initial attempt is persisted before a proposal is
created. The browser displays pending authorization, a request hash, an estimate
and cancellation. It has no approval endpoint. While pending, source remains
revoked, production controls are disabled, and navigation requires cancellation.
GET polling reconciles the committed result; refresh does not POST generation.
Owned-context readiness also waits for authorized catalog metadata. Navigation
stays disabled while that GET is incomplete; a delayed catalog cannot silently
discard Pause or become a premature readiness proof. A controlled delay test
reproduced the earlier readiness race before this correction.
Financial connection replacement is serialized against short GET readers.
If an H1 commit happens between progress queries, the UI keeps polling until
the delivered pedagogical snapshot actually contains that commit; it never
invents the next phase or stops reconciliation on a stale snapshot.
The browser test observer uses a passive server socket-write witness for all
learner responses: Playwright's ordinary response-text promise was observed to
hang after aborted progress and catalog responses, and the experimental CDP
probe did not establish a usable capture in this Edge setup. Exact attempted complete/partial response bytes
are inspected alongside actual DOM/console/storage. Traffic is not buffered,
intercepted or rewritten; missing/incomplete witness coverage fails rather than
being omitted. The witness exists only in test memory, not a browser route/log.

The attended local supervisor presents, separately:

1. A prospective exception acknowledging the historical fourth-smoke prohibition,
   bound to the single proposal, historical hashes, risk policy and expiry.
2. The full financial/request review and a distinct exact-call confirmation.

Neither confirmation is provided automatically. After approval, the existing
gate validates actual bytes, reserves and consumes the ticket durably. The
credential-owning child claims that consumed ticket once more, durably, before
key access. Restart marks in-flight work uncertain and never redispatches it.
Pending, unconsumed proposals may be explicitly reconstructed by the attended
supervisor only if frame, bytes, versions and fingerprints still match and the
original expiry has not passed. Cancellation/expiry cannot be undone by replay.

Once H1 is accepted, Continue applies the already authorized canonical retry
through the harness without another model call. A corrected response is assisted
evidence, not independent mastery. Another unsupported gap stops safely.
Kiselev and ordinary offline learning retain their existing mock path.

## Accounting and historical integrity

The three original files, authorizations and identities remain immutable. The
first USD 0.044070 timeout hold stays unresolved; dashboard absence is not proof
of non-dispatch. The second/third records retain USD 0.006378/0.006543.
Conservative historical carry is USD 0.056991, even across new sessions/days.

The prospective exception does not reconcile, clear or reclassify the hold and
does not itself authorize a call. Its approval and the individual approval are
distinct append-only records in the existing anchored accounting architecture.
The internal legacy `*_offline` transition names remain for schema compatibility;
the new immutable approval records distinguish synthetic and real purpose.

The atomic reservation path retains USD 0.05/request, USD 0.25/session,
USD 1/day, 18/day, concurrency 1 and 3 RPM. All historical exposure is carried.
A new uncertain obligation blocks another call; the historical exception does
not cover it. Provider token usage is not invoice settlement and never silently
releases a reservation. A confirmed usage report is recorded with its estimate,
while the hold remains until evidence is reviewed. Anchor mismatch or rollback
blocks admission instead of resealing or resetting the store.

The existing 10s connect, 10s write, 120s headers, 15s body inactivity,
180s forwarder, 200s agent and 210s worker deadlines are unchanged. No automatic
retry, fallback, reasoning escalation or fourth legacy smoke grant exists.

## Fresh public pricing review

Anonymous official documentation was reviewed again on 2026-10-25. The rendered
[pricing table](https://platform.kimi.ai/docs/pricing/chat) shows K3 rates per
million tokens of $3 input, $15 output, $0.30 cache read, $3 five-minute write and
$6 one-hour write. Tax is excluded; caching defaults to five minutes.
[Chat usage](https://platform.kimi.ai/docs/api/chat) includes reasoning in
completion accounting. The [balance documentation](https://platform.kimi.ai/docs/api/balance)
describes USD balances and possible debt; [project budgets](https://platform.kimi.ai/docs/guide/org-best-practice)
do not establish an invoice ceiling.

The seven anonymous entity hashes/timestamps, rendered observation and an
**unapproved/incomplete** candidate are under
`learning-os-7cd-review/2026-10-25-v1/`. Raw HTML is not archived. Contractual
currency, jurisdiction/tax allowance, rounding/granularity and human review
remain explicit decisions. No candidate is installed as approved pricing.

The existing estimator uses serialized UTF-8 bytes plus 1,024 structural units
as a conservative **application admission assumption**, not exact K3 tokenization
or an invoice guarantee. It reserves full output, base input plus the largest
cache-write tariff, and the reviewed tax allowance, rounded upward. With maximum
body size, the current observed pretax calculation would be USD 0.047616; this
does not approve that estimate or any tax assumption. The actual smaller H1
body is measured by certification. Any reviewed estimate above USD 0.05 blocks.
Actual provider liability may exceed the estimate under Path B. Taxes, rounding,
cache semantics, delayed accounting and uncertain dispatch remain disclosed.

## Reproduction and isolated manual UAT

Run from the repository root in PowerShell:

```powershell
.\scripts\start-learning-os-controlled.ps1
```

This executes the complete earlier 907-Python/998-browser/108-stage inventory
plus all 14 tests from the subsequent 7C preparation and the new suites in a new
immutable `learning-os-7cd-runs/<uuid>/` directory.
Every mandatory test must execute. Stages remain bounded by the existing
600-second deadline; aggregate verification fails on missing stages, mismatched
fingerprints, skips, timeouts, cleanup errors or surviving processes. An old
JSON cannot mint the in-memory activation capability. `full_certification=false`
remains the evidence mechanism's conservative flag; this is not full V1 or
paid-provider certification.

The first implementation run `55f34943b59b4708a4075834922604ac` was deliberately
stopped at a stage boundary when inventory review found that the 14 preparation
tests had not been added to its plan. Snapshot verification refused continuation
after the runner correction. Its partial evidence/failure is preserved; it is
not a certificate and its stages are not substituted for fresh execution.
The second partial run `1a03d1496a0548668043bb97f7ef0b65` was also stopped at a
stage boundary after review identified a missing pre-read path check in the new
pricing-file loader. The correction rejects profile/authentication paths and
links before opening the file. No credential was accessed. This partial run is
not a certificate; final certification executes the entire inventory again.

For an attended **offline** browser after that same fresh certification:

```powershell
.\scripts\start-learning-os-controlled.ps1 -OfflineSession
```

1. Select Ponder, read its authorized excerpts, and start. The old Edge context
   and its popups must be destroyed, and server source access revoked.
2. Enter an incorrect but complete numerical attempt. Check the explicit
   pending-authorization screen rather than an indefinite processing indicator.
3. In the local terminal type `REVISAR`, identify yourself as the **synthetic**
   reviewer and examine both reviews. Copy each exact displayed confirmation
   only if desired. These approvals concern a local HTTPS mock, not Kimi.
4. Observe canonical H1 arrive automatically. Continue must open the retry form
   without a second model request. Correct the attempt and end the session.
5. Confirm assisted correction and unmet mastery; no conceptual inference or
   review date is invented. Refresh pending work or cancel it in another run;
   neither action generates a model request.

Only a disposable `%TEMP%/learning-os-m6c-*` state root is accepted. The real
learner database is never migrated. To retain isolated learner state use
`-StateDirectory` with the marked temporary root printed by the launcher.
Synthetic financial authority is disposable and is never converted to real
authority; an orphaned browser proposal cannot dispatch without a matching
financial record. This is a safe failure, not a new attempt or reconciliation.

## Future human review — proposals only

No paid command is authorized by this document. Technical real mode additionally
requires a fresh in-memory certificate, `-ReviewedRealSession`, a fresh complete
`-ReviewedPricing` file and an attended exact transport-enablement confirmation.
Only then may a separately confirmed production proposal store be opened or
initialized. The browser never receives the enablement capability or key.

Proposed **7C diagnostic**: one Ponder H1 action on isolated synthetic v4 learner
state; exact installed SDK bytes/hash, model, endpoint, source/domain versions,
current fingerprints, price hash, expiry and local estimate fixed at review.
The estimate must be at most USD 0.05; 3 historical consumed identities remain
spent. A fresh operation/ticket is required, never a reused historical identity.

Proposed **prospective exception**: acknowledge the historical fourth-smoke
prohibition explicitly; allow one named additional operation under Path B while
carrying the original unknown obligation; preserve all historical hashes; expire
no later than that proposal (at most 300s). This is not approval of the exception.

Before the exact call, the human must approve current currency/rates, cache TTL
and accounting, tax/rounding/granularity assumptions, source hashes and expiry;
then examine residual-risk disclosure, the history carry, remaining budgets,
operation/body/fingerprint binding, exception status and expiry. A separate
exact-call confirmation is required after exception approval. The previous
illustrative USD 0.046221 is not an approved amount.

Proposed **7D UAT** permits at most two model requests, each independently
reviewed/authorized, and at most USD 0.10 in estimated new exposure. A single
H1→Continue→corrected-answer session needs only one request. A second request
is not covered by the first exception. An uncertain first new dispatch blocks
it until separate evidence/accounting review; do not automatically clear or
override that hold to run UAT. There is no authorization or obligation to use
two calls. No actual exception, live ticket, key access or provider request has
been approved by this implementation.
