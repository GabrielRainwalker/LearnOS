# Second Gate B grant — offline implementation

This adds one separately authorized smoke to the existing Hermes worker → exact
serialized request gate → credential-owning forwarder. It adds neither an agent
loop nor an HTTP client. The native CLI and live learner surface remain disabled.
No real provider request or real profile/key access is authorized by this task.

## Historical evidence and compatibility

The original `.learning-os-gate-b/surface.sqlite3` remains exclusively read-only.
The implementation uses SQLite `mode=ro` plus `PRAGMA query_only=ON`, compares its
SHA-256 before and after reading, and rejects reparse paths and active SQLite
WAL/journal sidecars. No legacy schema migration or writable legacy constructor
is used by the new launcher. Compatibility is additive, in the fixed sibling
`.learning-os-gate-b/second.sqlite3`. That file is not created during certification.

Required historical digest:

```text
6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7
```

The legacy authority must still be singleton id 1, consumed, linked to reservation
`5b18463b09564d57bad48cb4988d807d` and request
`9107f78ee949340e077e180c742da306d161b98017f03988`. That row must remain unresolved
with `provider_timeout`, 44,070 micro-USD reserved, and no cost or usage. Dashboard
absence is not reconciliation or proof that no request was sent. Changed evidence
blocks this narrowly bound exception; it is never silently reset or relabeled.

## Scope and one-use authority

The new launcher first runs all existing Gate A, Gate B, actual-Hermes and browser
checks plus the second-grant suites. All relevant fingerprints must match before
and after testing. Only the fresh in-memory `_SecondPermit` can reach production;
JSON reports remain diagnostic. There is no configurable production state path,
endpoint, budget, timeout, output limit or mock routing.

Three explicit switches, interactive stdin and a distinct exact confirmation are
required. The application claims the fixed sidecar with exclusive creation after
confirmation. Even an empty file left by a pre-authorization crash blocks a later
launcher: no automatic cleanup, fresh journal, rearming or resume is offered.
Simultaneous launchers cannot both claim it.

`second_authority` stores a fresh UUID grant, unique ordinal 2, fresh request
identity, full certified fingerprint digest, historical file digest, plan hash,
exact endpoint and the human risk acknowledgement. Admission is transactional and
bound to that grant/session/request. The actual serialized wire and fresh spending
reservation are committed before the child starts. In the existing forwarder the
matching committed grant is irreversibly consumed before the loader, TLS or HTTP.
Exactly one competing consumer can win. Restart cannot reauthorize the ordinal,
even if it crashed while authorized/reserved/committed and never loaded a key.
A third grant is always denied, including after successful settlement.

Authority identity and lifecycle cannot be reset by normal SQLite updates/deletes.
`second_audit` has append-only update/delete denial triggers. Authorization,
reservation/exposure, commit, consumption, dispatch and accounting transitions
append fixed metadata only. Spending updates and their outcome audit commit in
the same transaction. No learner production, request messages, model prose,
credential, reasoning or private verifier values are stored in this audit.
The ledger/audit `dispatched` event records dispatch intent before starting the
child, not proof of HTTP transmission. Confirmed HTTP status and sanitized child
stage evidence remain distinct from reservation counts. Null status does not
establish whether an upstream request was sent.

These controls trust the local application/filesystem. Arbitrary malicious edits
to Python or deletion/replacement of the sidecar, triggers or executable by its
owner are outside the existing certified threat model. Do not delete either
journal to repeat a smoke. Diagnostic reports never grant dispatch permission.

## Exceptional admission and aggregate exposure

The ordinary `UsageLedger` unresolved guard is unchanged. `SecondUsageLedger`
admits only the authorized ordinal-2 request, exempting only the exact historical
unresolved row from that concurrency denial. Every other active/unknown row
blocks admission. Any existing second reservation blocks another reservation.

The original full USD 0.044070 is charged in session exposure and carried into
every new daily window, once per window, even after midnight. Its uncertain
dispatch counts once in the new day's request-count bound as well. Other rows,
full held/rejected reservations, known settled costs, cooldown and dispatch
timestamps are included. Unrecognized or incomplete accounting data fails closed.
Combined historical/new admission enforces:

- New request: at most USD 0.05 (maximum current estimate USD 0.047616).
- Session: USD 0.25; day: USD 1.00; daily dispatch-count ceiling: 18.
- Three dispatches per rolling 60 seconds, persisted cooldown, one new active
  local dispatch. Competing claims/reservations/consumers serialize in SQLite.
- One lifetime additional grant/dispatch; no second-operation retry or third grant.

For the canonical 2,166-byte wire, the new reservation is USD 0.044070 and total
held admission exposure USD 0.088140. At the maximum 2,560-byte body the new hold
is USD 0.047616 and the combined hold USD 0.091686. No old hold is released when
the second settles. Timeout, process termination, missing credentials, partial
response, unknown usage and cancellation retain the new uncertain hold as well.
No automatic release/reconciliation mechanism is added.

The unchanged preflight estimate is `9 × (wire bytes + 1024) + 15 × 1024` micro-USD,
including full-price input plus conservative one-hour cache-write pricing and
maximum output including reasoning. Bytes are not exact K3 tokens. This remains
an application admission estimate, **not an absolute provider invoice guarantee**.
Known five-minute usage can settle; incompatible tariffs or usage fail closed.
The 2026-10-13 pricing review remains valid only through 2026-10-20, inclusive.
Expired assumptions block dispatch and require review plus fresh certification;
the launcher cannot update pricing or increase budgets.

## Preserved isolation and timeout boundaries

The actual installed `AIAgent.run_conversation` and plugin tool dispatch remain
the execution path. Operational request projection and the independent gate
replace/check the whole serialized request, excluding dirty source/gold history.
Full runtime/dependency/skill/config fingerprints are rechecked before the worker;
application code is rechecked at the forwarding boundary without hashing the
entire SDK during its request wait. The child matches the sealed fingerprint
digest to the committed grant. Grant/audit metadata is outside model context.

The fixed upstream contract is `https://api.moonshot.ai/v1/chat/completions`,
`kimi-k3`, explicit `reasoning_effort: low`, completion limit 1,024 including
reasoning, non-streaming, one required tutor tool, no auxiliary calls, retries or
fallback. No external token estimator is called. Credential path and parser are
unchanged; only the forwarding child can enable the fixed profile read after
consumption. The historical journal is additionally allowed only through its
exact read-only SQLite URI and read-only file access. All response paths retain
the existing canonical DTO projection and sanitized stage/status diagnostics.

Timeouts are unchanged: connect 10 s, write 10 s, pool 1 s, headers 120 s,
body inactivity 15 s, forwarder lifetime 180 s, SDK gate/stale 195 s,
agent run 200 s, worker supervisor 210 s. Local waiting is not billed token usage.
Neither a timeout nor parent death proves remote generation stopped. The old
remote dispatch remains indeterminate; this exception cannot certify that no
old provider computation exists. Application-side serialization and the existing
one-connection guard bound the additional local request. Arbitrary OS death may
leave a child running; the spent grant and fixed journal prevent redispatch.

Only the existing deterministic harness can accept a canonical action or write
evidence. The smoke uses a temporary Ponder harness session with the existing
canonical incorrect attempt; it does not activate a learner browser or modify
existing pedagogical state. Source-closed/model-input and learner-output
isolation remain separate acceptance gates.

## Offline checks and future command

`scripts/test-learning-os-kimi-second-smoke.ps1` takes the same seven runtime
arguments below and no authorization switches. It reruns the entire mandatory
certification with synthetic profiles and local HTTPS only.

After a **separate explicit real-world approval**, the exact future command is:

```powershell
.\scripts\start-learning-os-kimi-second-smoke.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' `
  -AuthorizeSecondSmoke -AcknowledgeRetainedHold -AcknowledgeApplicationBound
```

After fresh certification, enter exactly:

```text
AUTHORIZE SECOND KIMI REQUEST; RETAIN USD 0.044070 UNKNOWN HOLD; APPLICATION BOUND ONLY; NO INVOICE GUARANTEE
```

This command has **not** been executed during implementation. No subsequent live
study follows it. An unsuccessful/uncertain second smoke consumes the additional
grant permanently. It cannot be repeated automatically or by the same launcher.

## Complete certification result — 2026-10-14

The new offline PowerShell launcher exited **0** without any real authorization
flags. [The complete report](learning-os-kimi-second-smoke-results.json) includes
all reproduced baseline suites and the new tests. Installed Hermes remains
`eb8d21f482142c236550762ebdb5df4004c39696`. All before/after relevant fingerprints
matched. Certified application digest:

```text
fc6743531f38d4acdc71a6d12ace36f174f85988e5ffb8a18673d13a45abce24
```

| Suite | Passed | Failures / errors / skips |
|---|---:|---|
| Original core + installed boundary | 46 | 0 / 0 / 0 |
| Surface units | 37 | 0 / 0 / 0 |
| Original actual Hermes loop | 21 | 0 / 0 / 0 |
| Gate A units | 30 | 0 / 0 / 0 |
| Gate A actual runtime / HTTPS | 26 | 0 / 0 / 0 |
| Existing Gate B units | 28 | 0 / 0 / 0 |
| Existing Gate B actual runtime / HTTPS | 27 | 0 / 0 / 0 |
| New second-grant units | 35 | 0 / 0 / 0 |
| New second-grant actual runtime / HTTPS | 19 | 0 / 0 / 0 |
| Original browser | 53 | 0 failures |
| Forwarded browser | 53 | 0 failures |
| Budget browser | 8 | 0 failures |
| Renderer | 12 | 0 failures |

Total **269 Python tests**: all previous **215** plus **54** new; all **126**
browser/renderer checks preserved. Model-input and learner-output isolation
passed independently. Browser refresh/back/restart behavior, incomplete identity
and feedback, accepted history, assisted-mastery exclusion and idempotency passed.

New tests establish exactly-one competing grant/reservation/consumer winner,
cross-day hold and count carry, overspending before the credential-owning child,
fingerprint mismatch before credential loading, missing admission, dirty-context
projection, auxiliary denial, encoded private content removal, low/1,024-token
serialization, partial/header/body failures, killed forwarder, TLS rejection,
429/no-retry, credential failure after consumption and immutable audit rollback
on storage failure. The production credential-location branch was exercised with
a wholly synthetic installation, test-only local DNS/CA routing and competing
actual forwarding subprocesses. Only one mock HTTP request was received; replay
failed before a deleted synthetic key could be read.

Development encountered a sandbox read denial for installed public Hermes code;
the authorized offline run used the installed interpreter/source with appropriate
filesystem access. One encoded-reflection fixture initially reported output over
the unchanged 1,024-token limit and was correctly withheld. Correcting that mock
usage to 900 tokens allowed the intended leakage assertion to run. No security
assertion, timeout, output or spending limit was weakened.

Final read-only historical validation still matches the original SHA-256,
consumed id 1, unchanged identities, unresolved 44,070 micro-USD and NULL usage/cost.
The production `second.sqlite3` is still absent. No second real grant has been
created. **Zero real Kimi calls, no real profile/key access, no live activation.**

The application is ready for a separate decision authorizing the bounded second
smoke while retaining the historical unknown hold and accepting the documented
invoice uncertainty. The future launcher reruns fresh certification and requires
all acknowledgements and exact interactive confirmation. It remains blocked if
history, fingerprints, pricing eligibility or persistent exposure changes.
Real latency/tool completion, historical billing/remote activity and absolute
invoice bounds remain unverified. If an absolute invoice cap is required, real
dispatch is still blocked. This is offline certification, not live-provider or
full Learning_OS V1 acceptance.

## File manifest

Added: `learning_os/surface/second_authorization.py`, `second_transport.py`,
`second_launcher.py`; `tests/learning_os/test_second_smoke.py`,
`second_runtime_checks.py`; `scripts/test-learning-os-kimi-second-smoke.ps1`,
`start-learning-os-kimi-second-smoke.ps1`; this document and its diagnostic
`learning-os-kimi-second-smoke-results.json` report.

Modified: `learning_os/surface/smoke_transport.py` (authorization/payload extension
points reused by the second runtime), `learning_os/surface/kimi_forwarder.py`
(second-authority consumption and narrowly scoped read-only historical access),
`docs/setup/learning-os-kimi-smoke.md` (link to this separate implementation).

No harness, policy, fixture, ADR, skill, reference repository, learning material,
installed Hermes code, live profile or historical journal changes. The additive
sidecar preserves the relational-state/runtime boundary; no ADR conflict found.
