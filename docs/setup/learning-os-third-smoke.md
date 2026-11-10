# Third and final diagnostic Gate B — offline implementation

This implementation permits one separately authorized final diagnostic operation
through the existing Hermes worker, independent complete-request gate and isolated
credential-owning forwarder. It does not run a real smoke, read the real profile,
create a production grant, or activate live study during development.

## Fixed scope and immutable history

The production state directory remains `.learning-os-gate-b`. Only the fixed new
`third.sqlite3` can contain the final grant. The first `surface.sqlite3` and the
settled `second.sqlite3` are exclusively immutable, read-only inputs. The
[read-only evidence snapshot](learning-os-kimi-third-history-evidence.json)
records their unchanged hashes and financial/authorization metadata only.

| Evidence | Required immutable value |
|---|---|
| First file SHA-256 | `6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7` |
| First authority | id 1 consumed |
| First reservation | `5b18463b09564d57bad48cb4988d807d`, unresolved, USD 0.044070, no known usage/cost |
| Second file SHA-256 | `c31bcbbc25121ec17657677824a7ea0e1b7709b1363f3bbd60e31efb3137d8e1` |
| Second authority | `0520fe7ee2a04273bbf57f9ddae7ca7e`, ordinal 2 consumed |
| Second reservation | `16c394adf3364ad9bf9bbeaef1d97d99`, settled, estimated cost USD 0.006378 |

The original indeterminate dispatch is not reclassified as unbilled. The second
settlement is not recalculated or reconciled with the approximate dashboard
amount. Both prior request identities, timestamps, reservations, usage and audit
records remain unchanged. The pre-existing real-smoke report is preserved; this
milestone uses a new certification report path.

History readers use exact read-only SQLite URIs and `PRAGMA query_only=ON`, reject
reparse paths and active SQLite journal/WAL sidecars, and hash before/after reads.
The second history reader requires the exact consumed grant, settled reservation
and known usage (671 input, 291 output, 13 reasoning within output, 0 cached reads,
512 cache writes, cost 6,378 micro-USD). Changed/missing/ambiguous historical
evidence blocks the exception. Production cannot override history digests.

## Reuse and authorization lifecycle

The existing second-grant authorization and ledger code now shares lifecycle
mechanics between exactly two fixed internal scopes: second/ordinal 2 and
third/ordinal 3. Its original schema, confirmation and behavior remain unchanged.
There is no public ordinal parameter, reusable grant allocator, fourth scope or
configurable production journal. The general `UsageLedger` unresolved guard is
unchanged. No Hermes source, harness, pedagogical policy, ADR, skill or fixture is
modified.

The third subclass binds both historical file hashes through a combined digest,
the full current certified application/dependency/Hermes fingerprint digest, a
fresh UUID grant, fresh request identity, session and request plan. The same
transactional reserve → commit actual wire hash → dispatch intent → irreversible
child consumption sequence applies. Consumption precedes credential loading,
TLS and HTTP. Missing/mismatched fingerprints, stale histories, altered wire,
out-of-order calls, reused tickets and competing consumers fail closed.

Fresh mandatory certification creates an in-memory `_ThirdPermit`; a JSON report
cannot grant authority. The future real launcher additionally requires three
explicit switches, an interactive terminal and a new exact confirmation phrase.
It rechecks fingerprints/history/pricing after confirmation, then exclusively
creates `third.sqlite3`. An existing file, even empty after an early crash,
permanently blocks ordinary launcher reauthorization. No automatic cleanup,
resume, retry, fallback, rearming or fourth grant follows any outcome.

`third_authority` enforces unique ordinal 3 and irreversible lifecycle triggers;
`third_audit` has append-only update/delete denial triggers. Identity and hash
binding cannot be changed through ordinary application updates. Accounting and
its audit commit transactionally. Historical databases are never opened through
writable authorization/ledger constructors. The forwarder's file guard allows
both historical paths only for read-only file access or their exact `mode=ro`
SQLite URI, while only the new journal may be written.

As in prior milestones, arbitrary malicious modification/deletion of trusted
application code or its databases by the machine owner is outside the boundary.
Do not delete or replace a journal to obtain another grant. A parent process
dying cannot prove cancellation of remote work; consumed authority and the fixed
file prevent automatic redispatch. Local serialization does not prove that the
historical unknown remote request never existed or is unbilled.

## Spending eligibility

The original USD 0.044070 unknown hold always remains charged. Prior settled
spending is included in its applicable session/day window. Both history journals'
other entries, cooldowns and dispatch timestamps are included. Every other active
or unresolved record still blocks admission. A new third reservation is possible
only for its bound authorized grant/session/request, and only once.

| Current known exposure | Canonical 2,166-byte request | Maximum 2,560-byte request |
|---|---:|---:|
| Original unresolved hold | USD 0.044070 | USD 0.044070 |
| Second settled estimate | USD 0.006378 | USD 0.006378 |
| New full reservation | USD 0.044070 | USD 0.047616 |
| Aggregate session exposure | **USD 0.094518** | **USD 0.098064** |

Per-request USD 0.05, session USD 0.25, daily USD 1, daily dispatch count 18,
rolling 3 RPM and application concurrency 1 remain unchanged. The additional
reservation is computed before the credential-owning process starts. Other
ledger entries can exhaust eligibility; the table is not permission to ignore
them or proof of an invoice cap.

Dates use `America/Sao_Paulo`. The original unknown hold and conservative dispatch
count carry into each new daily window once. The second settled cost remains in
the lifetime session exposure; it counts in the daily window on its recorded day,
and does not become a daily hold forever. For the supplied histories on October
15, daily/session maximum exposure is USD 0.098064 with a three-request daily
bound. On a later day with no other entries, daily maximum exposure is USD
0.091686 and count bound 2, while session exposure remains USD 0.098064.

The unchanged admission formula is `9 × (actual wire bytes + 1024) + 15 × 1024`
micro-USD. It includes conservative input/cache-write assumptions and maximum
output, with reasoning included once. UTF-8 bytes plus allowance are estimates,
not exact K3 tokens. Actual provider billing/taxes are not absolutely capped by
this application. Explicit acknowledgement of that uncertainty remains required.
The existing 2026-10-13 rate review expires after October 20; stale assumptions
block dispatch, and this launcher cannot increase rates, budgets or token limits.

## Strict production response diagnostics

The final runtime inherits the existing actual `AIAgent.run_conversation`, plugin
authorization, request projection, tool execution and public interrupt. It sends
the same exact provider URL `https://api.moonshot.ai/v1/chat/completions`, model
`kimi-k3`, explicit Low, non-streaming, one required tutor function, 1,024-token
completion ceiling and no upstream retries/fallback/escalation. Fresh compact
history and the independent serialized-body gate exclude sources, gold and
private verification data. No extra model call is added for diagnostics.

The ordinal-3 credential-owning production branch calls the same strict
`validate_tool_reply` helper installed in the previous milestone. Structural
diagnostics retain fixed failure categories, bounded finish reason/call count,
expected-name/schema-validity Booleans and now a Boolean
`assistant_content_present`. This last field distinguishes prose presence from
an empty response without retaining any prose. Unknown values and wrong types
are filtered. No argument values, raw content, reasoning, credentials, learner
production or verifier records are logged or sent to the browser.

The operator summary classifies HTTP/transport failure, provider accounting or
response-contract failure, noncanonical pedagogical instruction, confirmed
harness policy rejection, and post-validation application failure separately.
It uses the actual stage/status as well as the legacy error code: a TLS/connect
exception carrying `invalid_provider_response` is a transport failure, while
response-header/body failure after a received status is a response-read failure.
Neither is mislabeled as a parsed response-schema rejection.
Only known persisted harness violation codes justify a harness-rejection label;
an unexplained post-validation failure is not guessed to be a policy rejection.
HTTP 200 and valid arguments alone do not establish success. Success requires a
persisted accepted harness instruction as well as forwarder validation success.
The harness remains the sole authority for phase, hints, assistance and mastery.

Complete responses with valid numeric usage can settle even when their action is
rejected. Partial responses, uncertain timeouts and unknown accounting retain
holds. Neither grants nor reservations are cleared by cancellation or restart.

Timeouts are unchanged: connect 10 s, write 10 s, pool 1 s, header read 120 s,
body inactivity 15 s, whole forwarder 180 s, SDK gate/stale 195 s, agent run
200 s and worker supervisor 210 s. Longer latency is not higher token billing.
K3's actual timing or tool compliance remains unverified by these offline mocks.

## Future command — separate real approval required

This command is documentation only and was not executed during implementation:

```powershell
.\scripts\start-learning-os-kimi-third-smoke.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' `
  -AuthorizeThirdAndFinalSmoke -AcknowledgePriorExposure -AcknowledgeApplicationBound
```

After all fresh certification passes, enter exactly:

```text
AUTHORIZE THIRD AND FINAL KIMI REQUEST; RETAIN PRIOR EXPOSURE; NO FOURTH GRANT; APPLICATION BOUND ONLY; NO INVOICE GUARANTEE
```

Any earlier first/second confirmation is invalid. Declining creates no grant.
No live learner session follows the smoke. An unsuccessful final smoke cannot be
rerun by this mechanism, including a timeout before any confirmed HTTP request.

For offline reproduction only, use `scripts/test-learning-os-kimi-third-smoke.ps1`
with the same seven runtime arguments and no authorization switches. Its report
is `docs/setup/learning-os-kimi-third-smoke-results.json`, separate from historical
first/second reports. There is no learner activation flag.

## File manifest

Added: `learning_os/surface/third_authorization.py`, `third_transport.py`,
`third_launcher.py`; `tests/learning_os/test_third_smoke.py`,
`third_runtime_checks.py`; `scripts/start-learning-os-kimi-third-smoke.ps1`,
`test-learning-os-kimi-third-smoke.ps1`; this document,
`learning-os-kimi-third-history-evidence.json`, and
`learning-os-kimi-third-smoke-results.json`.

Changed: `learning_os/surface/second_authorization.py` (shared fixed-scope
lifecycle/history hooks; no historical schema migration), `kimi_forwarder.py`
(fixed third claim and both read-only historical paths), `response_validation.py`
and `smoke_diagnostics.py` (content-presence Boolean only; predicates unchanged).

Prior uncommitted response-diagnostic work and user-supplied real-smoke results
are preserved. No harness, policy, ADR, skill, fixture, reference repository,
learning material, credential loader, provider client, timeout or live profile
changes are made. Native CLI and live learner activation remain disabled; this
milestone cannot certify live-provider reliability or full Learning_OS V1.

## Fresh offline certification result — 2026-10-15

The offline test launcher completed with exit code 0. The
[complete diagnostic report](learning-os-kimi-third-smoke-results.json) records
the pinned Hermes commit, complete dependency/configuration fingerprints and all
individual suites. Application fingerprint:
`cb3ea028672bd59efb2e46e10bef0b95d7ab9bc4a669f51b1f570132240af5d8`.
Fingerprints matched before and after execution.

| Python suite | Passed |
|---|---:|
| Original deterministic harness/boundary | 46 |
| Existing surface units | 37 |
| Existing actual-Hermes surface integration | 21 |
| Gate A units / actual-Hermes HTTPS integration | 30 / 26 |
| Gate B units / actual-Hermes integration and response validation | 62 / 57 |
| Second-grant units / actual-Hermes integration | 35 / 19 |
| New final-grant units / actual-Hermes integration | 23 / 57 |
| **Total** | **413** |

All 333 pre-existing tests are preserved; the final-grant addition contributes
80 tests. There were zero Python failures, errors or skips. All **126
browser/renderer checks** passed (53 original browser, 61 forwarded browser and
budget checks, and two sets of 6 renderer checks). Restart, refresh, idempotency,
negative leakage, model-input isolation and learner-output isolation passed.

The new actual-Hermes runtime suite took 525.634 seconds. The production
forwarder's ordinal-3 branch was exercised with synthetic credentials, a local
HTTPS mock and competing child consumers. The same production strict validator
handled every response scenario. A valid canonical call reached the harness;
malformed replies and unapproved actions were withheld. Confirmed wrong-phase
harness rejection remained distinct from provider/schema and canonical
instruction failures. TLS failure classification was regression-tested as a
transport failure, rather than an inferred schema failure.

An initial run was stopped to correct that diagnostic classification. Its partial
results did not authorize anything. The subsequent fresh complete run above
passed without skipping or weakening any mandatory check or timeout.

Read-only final verification confirmed both historical database SHA-256 values
and the existing real second-smoke report hash remain identical to the evidence
snapshot. No production `third.sqlite3` exists, no third authorization was
issued, no real profile/key was read and **zero real Kimi calls** occurred.
`git diff --check` passed.

The implementation is ready for **separate explicit approval** of one final
diagnostic smoke, subject to the launcher's fresh executable certification,
immutable-history checks, valid pricing assumptions, spending admission and
new interactive confirmation. This offline result itself does not authorize
dispatch. All production and learner-facing activation remains disabled by
default. No absolute invoice guarantee is established; actual provider behavior,
the historical indeterminate remote outcome and remote cancellation remain
unresolved risks.
