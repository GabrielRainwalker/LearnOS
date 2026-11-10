# Gate B implementation and offline certification

For the separately approved, offline-only second-grant implementation, see
[second smoke authorization](learning-os-second-smoke.md). It preserves the
original consumed authority and unresolved journal; it does not rearm this
first-smoke launcher or authorize a second real request.

For the Windows preflight browser failure investigation and the subsequent fresh
offline certification, see [the 2026-10-14 diagnosis](learning-os-gate-b-browser-diagnosis.md).
The dated implementation results below describe the earlier run, not the updated
application fingerprint.

For the subsequent real smoke's unresolved timeout, read-only journal evidence
and offline diagnostic corrections, see [the unresolved-smoke diagnosis](learning-os-unresolved-smoke-diagnosis.md).
The existing consumed authority and unresolved reservation must not be reset to
rerun the smoke.

For the subsequent offline timeout changes, current fixed budgets, their test
coverage and remaining cancellation risks, see [timeout reliability](learning-os-timeout-reliability.md).
The three-second latency statement below describes the original implementation.

This implementation adds one explicitly authorized Kimi Open Platform smoke
operation to the existing worker → independent gate → credential-owning forwarder
path. It does not add another agent or HTTP client, change pedagogical policy, or
enable learner-facing live mode. This development task makes **zero real Kimi calls**
and does not access the actual Hermes profile or key.

## Execution and authority

The production URL is exactly `https://api.moonshot.ai/v1/chat/completions`.
There is no configurable endpoint, fallback or remote token-count call.
The model is `kimi-k3`, effort explicitly `low`, streaming false, required tutor
tool, and HTTP retries zero. The same `AIAgent.run_conversation`, plugin ticket,
complete request projection, exact serialized gate and public interrupt are reused.
Gate B permits only one worker/generation; even deterministic policy repair cannot
make another model request. Auxiliary paths remain denied.

The production launcher runs the entire Gate A and new Gate B offline suites
first, compares runtime/application/configuration/skill fingerprints, and receives
an in-memory permit. JSON reports cannot grant authority. After certification it
requires both command switches and an interactive terminal, followed by the exact
typed phrase:

```text
AUTHORIZE ONE KIMI REQUEST; APPLICATION BOUND ONLY; NO INVOICE GUARANTEE
```

Fingerprints are rechecked after confirmation. No profile access occurs before
this process. The fixed persistent journal is `.learning-os-gate-b/surface.sqlite3`;
the launcher cannot select a fresh journal to retry. Its singleton authorization
record binds a complete request-plan hash and application fingerprint. Authority
is committed to the actual serialized body and reservation, then irreversibly
consumed in the forwarding child **before** credential loading, TLS or HTTP.
Crashes, missing credentials, TLS failures and uncertain timeouts do not reset it.
Do not delete or move this journal to repeat a smoke. Any further request needs a
separate explicit decision and implementation; automatic rearming is absent.

The temporary Ponder session captures the canonical incorrect fixture using the
existing deterministic harness. Successful output is a persisted canonical action;
raw prose, reasoning, arguments, provider errors and transcripts remain private.
Mastery is never written by the model. The smoke runtime cannot instantiate the
browser, even with an offline or private browser-test permit.

## Credential and network boundaries

Only the forwarding child can read the `.env` at the installed Hermes source's
parent `profiles/learning-os` directory. For the configured installation this is
`%LOCALAPPDATA%/hermes/profiles/learning-os/.env`. The loader extracts exactly one
`KIMI_API_KEY`, supports simple quoted values, and rejects duplicates, interpolation,
multiline keys, malformed keys and oversized files. It never loads values into
process environment or sends them to the worker/supervisor plan. Other profile
files, credential files and credential writes are denied. Reparse/path escapes
are rejected. The key is checked for reflection before any model response leaves
the child. Gate B additionally replaces responses with an allowlisted canonical
tool DTO: no provider prose, reasoning, IDs or internal notes reach Hermes, including
encoded credential reflection. The deterministic harness remains the action/state
authority. All exceptions and provider errors have fixed diagnostics.

The child resolves only `api.moonshot.ai:443`, connects only to an address returned
for that exact name, allows one connection attempt, uses normal trusted CA and
hostname verification, ignores proxies, refuses redirects, and forbids UDP and
subprocess escape. The existing bounded HTTP timeout remains three seconds;
no failure triggers retry or effort/budget escalation. Real K3 latency and success
under that deadline remain untested.

Offline tests use generated profiles, the same production URL/Host/SNI and an
ephemeral CA. Test-only DNS routing confines sockets to the local HTTPS peer.
The production launcher exposes no mock routing or CA option. One additional
transport test exercises the actual production credential-location branch with
a wholly synthetic installation, test-only DNS/CA injection, and two child
processes; the second process is rejected before reading credentials.

## Billing preflight: application bound, not invoice guarantee

Investigated the official [parameter reference](https://platform.kimi.ai/docs/api/models-overview),
[pricing explanation](https://platform.kimi.ai/docs/pricing/chat),
[token-estimation API](https://platform.kimi.ai/docs/api/estimate), and
[K3 model repository](https://github.com/MoonshotAI/Kimi-K3). The API docs direct
clients to remote token estimation; no authoritative local contract for Open
Platform's exact text/tool formatting and billing overhead was established.
The remote estimator was **not called**. Local-model tokenizer availability alone
would not prove equivalence to provider billing or taxes.

Gate B tightens the body to **2,560 UTF-8 bytes** and the completion limit to
**1,024 tokens including reasoning**. Essential instructions, state and the full
tool schema are not truncated. Requests exceeding either contract fail closed.
This is below the previous 2,048-token authorization ceiling; reliable real K3
reasoning and complete tool production within 1,024 tokens are not yet verified.
Gate A retains its original 4,096-byte/2,048-token limits.

The admission calculation uses integer micro-USD:

```text
9 × (actual serialized request bytes + 1024 structural token allowance)
+ 15 × 1024 maximum output tokens
```

The 9 micro-USD input assumption adds USD 3/M full-price input and USD 6/M worst
one-hour cache writes, with no cache-hit discount. It is deliberately conservative
about cache categories. Default five-minute writes and cached input cost less.
Output costs USD 15/M under the reviewed rate card; reasoning is included once.
The actual accounting path continues to admit only the known five-minute tariff;
an unexpected one-hour write or conflicting header is withheld, without releasing
an ambiguous reservation. Pricing review is dated 2026-10-13 and expires after
seven days, or when any known assumption fails. Updating it requires code review
and fresh certification; the launcher cannot change rates or budget.

At the maximum body the application reserves **USD 0.047616**, leaving **USD
0.002384** below the unchanged USD 0.05 authorization. A 2,166-byte request reserves
USD 0.044070. Input bytes plus overhead are an **estimate**, not exact K3 tokens
or a demonstrated absolute provider-token upper bound. The finite application
reservation is not a provider-enforced dollar ceiling. Unknown formatting, tariff
changes, billing behavior and applicable taxes remain financial risks.

Without explicit acceptance of that distinction, the launcher **does not dispatch**.
If an absolute USD 0.05 invoice guarantee is still required, this mechanism remains
blocked until a provider-enforced cap or authoritative complete billing bound is
established. The acknowledgement switches do not claim such a proof.

Reservations happen transactionally before forwarding. Existing concurrency-one,
three-RPM, session/day money limits and daily request counts remain active. Known
usage settles once; unknown usage and uncertain failures preserve reservations and
pause further dispatch. A 429 records cooldown without retry. The authorization
stays spent regardless of ledger status. No restart reruns interrupted work.

## Commands

Run this task's offline certification with `test-learning-os-kimi-gate-b.ps1` and
the runtime arguments below, omitting both authorization switches. It launches no
real request or learner server.

**Future command only — requires separate explicit approval accepting the residual
financial risk. It has NOT been run during development:**

```powershell
.\scripts\start-learning-os-kimi-smoke.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' `
  -AuthorizeRealSmoke -AcknowledgeApplicationBound
```

After fresh certification, enter the exact phrase above. Declining, noninteractive
stdin, stale fingerprints/pricing or an existing authority record stops before
credential access. The final safe summary contains configured provider/model/effort,
HTTP status when received, numeric usage and accounting, and accepted action only.
An unknown HTTP outcome is not claimed as a confirmed sent request. Exit status
is nonzero when no harness action was accepted. No live study server follows.

## Certification result (2026-10-13)

The final full offline launcher exited **0**, with application fingerprint
`d07f8e9cb2ef48a20eace1525f54be2ce78f82e4cea422aa9a9159ecacc60ea5`.
Installed Hermes remains at commit `eb8d21f482142c236550762ebdb5df4004c39696`.
All before/after fingerprints matched. Only documentation and diagnostic reports
were updated after that run; a final application digest still matched.

| Suite | Passed | Failures / errors / skips |
|---|---:|---|
| Original regressions | 46 | 0 / 0 / 0 |
| Existing surface units | 32 | 0 / 0 / 0 |
| Existing actual Hermes loop | 21 | 0 / 0 / 0 |
| Gate A units/security | 30 | 0 / 0 / 0 |
| Gate A actual-runtime/HTTPS integration | 26 | 0 / 0 / 0 |
| Gate B units/security | 17 | 0 / 0 / 0 |
| Gate B actual-runtime/HTTPS integration | 17 | 0 / 0 / 0 |
| Original browser | 53 | 0 failures |
| Forwarded browser | 53 | 0 failures |
| Budget-refusal browser | 8 | 0 failures |

Total: **189 Python tests and 114 browser checks**. Model-input and learner-output
isolation passed independently in the reproduced Gate A suite. Gate B tests
additionally verified credential isolation, complete request serialization,
canonical response projection, raw/encoded credential-reflection containment,
Host/SNI/authentication, TLS trust failures, alternative endpoint refusal,
authorization/replay/timeout/crash irreversibility, missing admission, auxiliary
paths, budget exhaustion, HTTP error handling and mastery forgery rejection.
The browser refused smoke runtime activation.

Development runs caught and fixed a null-session browser guard error and two test
editing/probe-name mistakes. An intermediate certification was intentionally
interrupted for the stronger response allowlist. No assertions were weakened;
the final fresh complete run passed. Public pricing Markdown was read without
authentication to confirm the USD 3/6 cache-write, 0.30 cached-input, 3 input and
15 output rates; no token-estimation/model/balance API call occurred.

**Zero real Kimi calls and no access to the live Hermes profile or key.** Production
forwarding is implemented but remains disabled by default. Real dispatch awaits
separate approval accepting the stated financial uncertainty, or an authoritative
absolute billing cap if that remains mandatory. Key validity, account permission,
real K3 latency and tool completion within 1,024 tokens remain untested. Live
learner-facing activation remains disabled; full V1 acceptance is not claimed.

## Exact file manifest

Added:

- `learning_os/surface/smoke_authorization.py`
- `learning_os/surface/smoke_transport.py`
- `learning_os/surface/smoke_launcher.py`
- `tests/learning_os/test_smoke.py`
- `tests/learning_os/smoke_runtime_checks.py`
- `scripts/test-learning-os-kimi-gate-b.ps1`
- `scripts/start-learning-os-kimi-smoke.ps1`
- `docs/setup/learning-os-kimi-smoke.md`
- `docs/setup/learning-os-kimi-smoke-results.json` (generated)

Changed:

- `.gitignore`
- `learning_os/surface/kimi_forwarder.py`
- `learning_os/surface/usage.py`
- `learning_os/surface/worker.py`
- `learning_os/surface/model_gate.py` (description only)
- `learning_os/surface/server.py`
- `learning_os/hermes/harness_plugin/adapter.py`
- `tests/learning_os/live_mock.py`
- `docs/setup/learning-os-kimi-live.md`
- `docs/setup/learning-os-kimi-live-results.json` (refreshed reproduced Gate A)
- `docs/setup/learning-os-surface-results.json` (refreshed reproduced surface certification)

The deterministic harness, fixture, pedagogical policy, architecture, ADRs, skills,
reference repositories and source materials remain unchanged. No architectural
conflict was identified. This certifies offline implementation, not live-provider
behavior, actual invoice limits or full Learning_OS V1 acceptance.
