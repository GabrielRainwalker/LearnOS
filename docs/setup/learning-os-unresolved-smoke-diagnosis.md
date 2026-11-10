# Unresolved Gate B smoke — read-only investigation, 2026-10-14

The historical smoke failed closed with an unresolved spending reservation. This
investigation makes **zero additional real Kimi calls** and does not read the real
profile or credential. The dispatch journal is opened with SQLite `mode=ro` and
`PRAGMA query_only=ON`; it is never opened through a writable harness/ledger class.

## Confirmed evidence

The [read-only evidence snapshot](learning-os-unresolved-smoke-evidence.json)
contains only journal metadata, hashes, accounting and sanitized receipt fields.
It contains no credential, model request/response, learner production or verifier.

| Field | Persisted value |
|---|---|
| Reservation | `5b18463b09564d57bad48cb4988d807d` |
| Request identity | `9107f78ee949340e077e180c742da306d161b98017f03988` |
| Generation | 1 |
| Body size | 2,166 UTF-8 bytes |
| Reserved amount | 44,070 micro-USD = USD 0.044070 |
| Status / reason | `unresolved` / `provider_timeout` |
| Cost / usage | NULL / NULL |
| Authority | Singleton id 1, permanently `consumed` |
| Endpoint | `https://api.moonshot.ai/v1/chat/completions` |
| Request journal | `done`, receipt `{"status":"withheld","reason":"provider_timeout"}` |
| Bound application digest | `c7453ab0527808869b4bdf273750e48db0072b28eef17d83dff5b3dbb3181673` |

Reservation creation was **2026-10-14 19:33:46.613428 UTC**; the dispatch-intent
timestamp was **19:33:46.620506 UTC**. The file's last-modification timestamp is
**19:33:51.626218 UTC**. The approximately five-second interval is consistent with
the inner three-second HTTP timeout plus child/agent overhead, rather than the
15-second parent deadline. File modification time is not a per-stage event log
and cannot conclusively establish the timeout subtype.

The file SHA-256 at the start of investigation is:

```text
6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7
```

There is no separate persisted forwarder stderr, exception type, HTTP timeout
subtype, stage log or real smoke-result JSON in the existing setup report. The
setup report held successful offline preflight only; a copy is preserved as
[historical preflight](learning-os-unresolved-smoke-preflight.json).

## Execution sequence and certainty

1. Explicit confirmation authorized one plan bound to the application fingerprint.
2. The real installed Hermes worker assembled a request. The independent gate
   admitted its complete body; otherwise the reservation below could not exist.
3. The supervisor reserved USD 0.044070 transactionally for the 2,166-byte body.
4. `SmokeAuthorization.commit` bound the plan, wire hash and reservation. The
   ledger's `dispatch()` recorded **intent before child execution**, not proof
   that HTTP bytes left the host.
5. The isolated forwarding child validated the request and consumed that matching
   authority before credential loading or networking. The consumed row proves
   this stage was reached. It does not independently prove credential loading.
6. The subsequent code loads the fixed credential, configures TLS and one allowed
   resolver/connection, and performs the POST with retries zero and a three-second
   HTTP timeout. Neither these stages nor transmitted bytes were persisted.
7. `provider_timeout` reached the supervisor. Historically it could mean either
   an `httpx.TimeoutException` during the exchange or the parent
   `subprocess.TimeoutExpired` at 15 seconds. Both collapsed to the same code.
8. Without validated numeric usage the ledger correctly retained the entire
   reservation as unresolved. The gate returned a fixed local 503 error; Hermes
   received no accepted tutor response, and the surface saved the safe withheld
   receipt. The launcher omitted that receipt's reason from its printed summary.

**Most precise supported failure stage:** after successful child authorization
consumption, timeout reported by the forwarding path, before accounting could
obtain validated usage. The evidence favors an HTTP timeout but does not resolve
connect/TLS, request-write, response-header wait or response-body wait.

The dispatch outcome is **indeterminate**. A null HTTP status alone cannot mean
not sent, sent, rejected or successful. The old HTTP timeout handler returned a
new `{"code":"provider_timeout"}` dictionary, discarding even a status already
received before a body timeout. The historical record cannot be repaired by
guessing, and new diagnostics cannot recover past network evidence.

For future evidence: a connect/pool timeout before HTTP transmission establishes
no application request was sent; a validated HTTP response establishes a request
was sent and answered, not necessarily successful or unbilled; read/write or
process timeout without a response remains indeterminate.

## Reproduced diagnostic defects and offline-only corrections

Two new actual-Hermes loop tests initially failed: a pre-header read timeout had
no stage metadata, and a body timeout after mock HTTP 200 had lost `http_status`.
The [before-fix result](learning-os-smoke-timeout-before-fix.json) records two
errors. After correction, both tests and a parent-process-timeout regression
passed: [targeted result](learning-os-smoke-timeout-after-fix.json).

The forwarder now preserves known status, wire size and validated numeric usage
on errors, with fixed stage and timeout enums. The operator diagnostic filter
accepts only allowlisted codes/stages, bounded integers and known guard events.
It excludes raw exceptions, stdout/stderr, headers, URLs, keys, provider prose,
reasoning and tool arguments. A parent-process timeout never interprets partial
child output as evidence. The launcher includes the receipt's failure reason and
the safe forwarder metadata, and saves its fixed operator result in the setup
report even when withheld. These fields are not added to learner routes or model
messages. A process crash before a result still cannot provide missing stage
evidence; no durable per-stage log has been added.

The timeout limits (HTTP 3 s, child 15 s, worker 45 s), one-shot authorization,
endpoint/model/effort, retries zero, request gate, reservation semantics and
pedagogical policy are unchanged. This fixes diagnostic loss, not demonstrated
real-provider latency or connectivity. No automatic rearming is implemented.

## Repeat-dispatch protection and reconciliation

The persistent singleton authority remains consumed; `authorize`, `commit` and
`consume` cannot be repeated. A process restart does not reset it. The ledger
also refuses new reservations while any unresolved reservation exists, including
on later days or other sessions. The completed request journal replays its saved
withheld receipt, without a new generation. These protections were verified on
synthetic journals; no mutation was attempted against the real journal.

The safest reconciliation is to **leave both records intact** and obtain
provider-side usage/billing evidence for the UTC interval above through a manual
account dashboard/export or provider support, without another completion request.
Ask whether that request was received and charged, and obtain input/output/cache
usage and actual billed amount if available. No provider request ID was preserved;
timestamp/model/account correlation may require support and may remain ambiguous.
Absence from a dashboard before billing settles is not sufficient proof of no
charge. A valid HTTP status, if recovered elsewhere, alone would not settle usage.

Only after conclusive evidence and **separate explicit approval** should a reviewed
reconciliation operation record actual accounting or release a proven unused
reservation. Preserve the original request identity, evidence and consumed
authority. Do not mark the model response accepted, create mastery, delete the
journal, change status merely to unblock a retry, or enable live study. The current
`settle()` deliberately accepts only `dispatched` records; it is not an approved
manual reconciliation mechanism for this unresolved record. None is executed or
added in this task. If evidence remains ambiguous, keep USD 0.044070 held.

## Files changed in this investigation

Modified code: `learning_os/surface/kimi_forwarder.py`,
`learning_os/surface/smoke_transport.py`, `learning_os/surface/smoke_launcher.py`,
`tests/learning_os/live_mock.py`, `tests/learning_os/smoke_runtime_checks.py`,
`tests/learning_os/test_smoke.py`.

Added code: `learning_os/surface/smoke_diagnostics.py`.

Added documentation/evidence: this file,
`learning-os-unresolved-smoke-evidence.json`,
`learning-os-unresolved-smoke-preflight.json`,
`learning-os-smoke-timeout-before-fix.json`,
`learning-os-smoke-timeout-after-fix.json`.

The final run refreshes the three existing certification result JSON files and
links this diagnosis from `learning-os-kimi-smoke.md`. Prior browser-diagnosis
changes already in the working tree are preserved. No real journal, harness,
ADR, skill, learning material, reference, live profile or runtime source is edited.

## Final mandatory offline certification

The complete unchanged `scripts/test-learning-os-kimi-gate-b.ps1` offline launcher
exited **0** against Hermes commit
`eb8d21f482142c236550762ebdb5df4004c39696`, without real authorization flags.
All relevant before/after fingerprints matched. The new application digest is:

```text
4c16f24f7a45299d799c616201acba461c416cd2e3aa2eb0d5cce7778cf80bda
```

| Mandatory suite | Passed | Failures / errors / skips |
|---|---:|---|
| Original core and Hermes-boundary regressions | 46 | 0 / 0 / 0 |
| Surface units | 37 | 0 / 0 / 0 |
| Surface actual Hermes loop | 21 | 0 / 0 / 0 |
| Gate A units/security | 30 | 0 / 0 / 0 |
| Gate A actual-runtime/HTTPS integration | 26 | 0 / 0 / 0 |
| Gate B units/security (17 existing + 5 new) | 22 | 0 / 0 / 0 |
| Gate B runtime integration (17 existing + 3 new) | 20 | 0 / 0 / 0 |
| Original browser checks | 53 | 0 failures |
| Forwarded browser checks | 53 | 0 failures |
| Budget-refusal browser checks | 8 | 0 failures |
| Renderer checks across both suites | 12 | 0 failures |

Total: **202 Python tests and 126 browser/renderer checks**, preserving all 194
previous Python tests and all browser checks. Model-input and learner-output
isolation passed independently. Synthetic restart, single-use authority, timeout,
credential containment, request-boundary, no-retry and mastery guards passed.

The [complete offline report](learning-os-kimi-smoke-results.json) and refreshed
[Gate A](learning-os-kimi-live-results.json)/[surface](learning-os-surface-results.json)
reports are diagnostic only; they grant no dispatch authorization. A final digest
check matched after documentation refreshes.

The actual journal integrity check returned `ok`; its final hash still matches
`6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7`.
Its single USD 0.044070 reservation remains unresolved and the authority remains
consumed. No reservation, cost, identity, status, receipt or authorization was
altered. There were **zero additional real Kimi requests** and **no real profile
access** during investigation. Live activation remains disabled. The historical
dispatch and billing remain indeterminate pending external evidence; this is
offline certification, not successful Gate B or live-provider certification.
