# Milestone 3 — Gate A: offline Kimi K3 forwarding certification

The original deliverable stopped at Gate A. A separately disabled Gate B mechanism
is now documented in [learning-os-kimi-smoke.md](learning-os-kimi-smoke.md);
its offline certification does not authorize credential access or real dispatch.
There is no general live activation permit. The existing
offline browser launcher remains a separate, stub-only interface. Gate A's JSON
report is diagnostic evidence and cannot activate a surface or a provider.

## Execution and isolation

The installed Hermes commit is `eb8d21f482142c236550762ebdb5df4004c39696`.
`MockForwardingRuntime` reuses `InstalledRuntime` and `AIAgent.run_conversation`;
it does not implement an agent loop. The actual native `kimi-coding` provider,
OpenAI SDK, registered tutor tool, middleware, guard ordering and public interrupt
are exercised with fresh temporary Hermes homes and histories.

```text
trusted surface → existing harness/SQLite → compact approved K3 request
→ actual isolated Hermes worker → independent serialized HTTP request gate
→ credential-owning HTTPS subprocess → controlled localhost K3 mock
```

The mock subprocess reads exactly its generated synthetic profile under its own
temporary home. It never resolves or reads the real `learning-os` profile. The
synthetic credential never enters the agent worker, browser, usage journal or
reports. Only the HTTPS child adds authentication. It does not forward the local
admission header or the Hermes placeholder key.

The agent's existing network/profile/source/process guard remains in force. The
forwarder has its own audit guard: only the exact loopback mock port is reachable;
external DNS/connections, alternate ports, UDP, subprocesses, foreign profile/key
reads and external writes are denied. Environment proxies are disabled. TLS
verification uses an ephemeral mock CA; mismatched certificates deny authentication
delivery. Production Moonshot/Kimi endpoints are rejected before credential access.

Each gate admission is bound to the full expected serialized request, a private
admission token and one generation. Native defaults, middleware omissions,
post-projection edits, streaming and auxiliary requests cannot bypass admission.
The installed Moonshot schema sanitizer is used without changing the harness
contract. The temporary mock surface has a private host binding independent of
`offline_test_mode`; that binding cannot be supplied through tutor arguments and
does not enable the native CLI or a real provider.

All model output remains private. The forwarder buffers a bounded non-streaming
JSON response before Hermes receives it. It checks required response/tool fields,
one tool call, complete arguments, essential usage, completion status and credential
reflection. A `length` finish, excess output, malformed/incomplete tools, unexpected
SSE, multiple tools, invalid JSON or missing essential usage is withheld. Raw prose,
reasoning, tool events, exceptions and transcripts never enter browser responses.
Hermes can invoke its private stream callback even for non-streaming prose; those
callbacks remain buffered and are independently covered by browser leakage tests.

The harness remains the only writer of pedagogical state and mastery. Financial
records are added to the existing surface journal, not the core schema. Source
materials, skills, ADRs, canonical fixture, reference repositories and the installed
Hermes source are unchanged.

## Request and completion limits

The final request explicitly contains `model: kimi-k3`, `reasoning_effort: low`,
`max_completion_tokens: 2048`, `tool_choice: required` and `stream: false`.
Temperature, K2-style thinking parameters and the old max_tokens field are omitted.
Complete serialization tests cover native default/high effort being replaced with
low and denial of missing/high/max effort after projection. See the official
[model parameter reference](https://platform.kimi.ai/docs/api/models-overview).

The request limit remains **4,096 UTF-8 bytes**, measured at the actual SDK and
upstream boundaries. Operational instructions, structured state, learner production
and the complete sanitized tutor schema are retained. No truncation is performed.
An oversized submission stays captured in the same harness attempt; it gets fixed
public refusal feedback and no HTTPS dispatch or spending reservation.

The mock includes successful complete tools within the 2,048-token combined output
budget, reasoning usage, and truncated/malformed responses. This certifies handling
of the protocol and failures. It does not show that the real K3 model reliably
finishes within 2,048 tokens; that empirical question remains outside Gate A.

## Spending and Tier 0 behavior

Rates were verified against [official K3 pricing](https://platform.kimi.ai/docs/pricing/chat)
on 2026-10-13: USD 3/M uncached input, 0.30/M cached input, 3/M five-minute cache
writes, 6/M one-hour cache writes, and 15/M output. Gate A permits only the default
five-minute policy. Writes and uncached input are exclusive categories; reasoning
is included in output cost and is not added again.

The selected strict limits are USD 0.05/request, 0.25/persistent harness session,
1/day and 18 dispatched requests/day, including failures and repairs. The local
day is America/Sao_Paulo. Tier 0 is enforced independently: concurrency one and
at most three dispatches in any rolling 60 seconds. An upstream 429 is not retried;
Retry-After produces a persisted cooldown. Invalid Retry-After falls back to 60
seconds. Neither provider errors nor budget refusals become pedagogical mistakes.

Before dispatch, reserve (in integer micro-USD):

```text
3 × (actual request bytes + 1024 structural input-token allowance)
+ 15 × 2048 maximum completion tokens
```

At 4,096 bytes this is **46,080 micro-USD = USD 0.04608**, below the request limit.
The input rule is a conservative local estimate, not a verified K3 tokenizer or a
hard guarantee about provider invoice charges. The estimate, output contract and
reported usage bounds must be checked separately before any future real-provider
approval. Missing essential usage or usage exceeding its reservation fails closed,
records any validated actual cost, and pauses further dispatches.

Successful usage replaces the reservation with a rate-based cost estimate. Cache
and reasoning breakdowns remain explicitly unknown when absent. Ambiguous failures
retain the full reservation. Known 429 rejections also conservatively retain it,
but become retryable only after cooldown, RPM and monetary checks. Restart never
resets accounting, releases unresolved reservations or automatically reruns work.
Exact application replay performs no new generation. Existing bounded policy repair
is separate from HTTP retries and still requires another authorized reservation.

The forwarding boundary preserves legacy top-level cached-token counts and
normalizes the five-minute cache-write header before accounting. A conflicting
header, unknown tariff or nonzero one-hour cache write is withheld and retains an
unresolved reservation; it cannot silently be billed at the five-minute rate.

Financial reservations and usage are transactional rows in `surface.sqlite3` (or
the test's equivalent surface journal). They contain identities, numeric usage,
costs and fixed codes, never raw requests, provider messages, keys or mastery data.

## Reproduce Gate A

From the repository root:

```powershell
.\scripts\test-learning-os-kimi-gate-a.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
```

This runs the entire original certification first, then Gate A unit tests, actual
Hermes/HTTPS integration and fresh browser checks against the forwarding mock,
including persistent budget refusal. It launches no learner server afterward.
This Gate A launcher has no real-smoke or real-provider study switch.

The original actual-runtime suite watchdog allows 900 seconds for repeated isolated
interpreter/plugin startup. Individual worker limits (45 seconds), the Hermes
conversation deadline (20 seconds), generation limits and HTTP timeouts remain
unchanged. The watchdog is a certification runner allowance, not a request budget.

Fingerprint coverage includes application/tests/configuration, the installed
provider registry and bundled provider code/manifests, Python/dependency code,
TLS CA data, timezone data, Node/browser drivers and executables. Tests and
fingerprints must pass in the same execution. Code remains frozen during that run.

The trusted local Python-runtime threat scope is unchanged: this is not an OS
sandbox against arbitrary malicious native code, a hostile administrator or edits
that bypass the launcher. Gate A certifies local protocol implementation against
the mock, not remote provider internals, key validity, account limits, billing
semantics, general tutoring reliability or full Learning_OS V1 acceptance.

## Certification result (2026-10-13)

The original Gate A delivery's final fresh launcher execution exited **0**. Its application fingerprint was
`bd3c70a6617f6e5c15a5646538c51eb9d1227665b3c52645ca402fcdbeed7e19`.
The installed commit and all required fingerprints matched before and after testing.
Gate A was subsequently reproduced within the full Gate B offline certification;
the refreshed JSON report holds its current fingerprint and the smoke setup document
records the additional test results. No JSON report grants activation.

| Suite | Passed | Failures / errors / skips |
|---|---:|---|
| Original harness/adapter regressions | 46 | 0 / 0 / 0 |
| Existing surface units | 32 | 0 / 0 / 0 |
| Existing actual Hermes loop | 21 | 0 / 0 / 0 |
| New Gate A units/security | 30 | 0 / 0 / 0 |
| New Gate A actual-runtime/HTTPS integration | 26 | 0 / 0 / 0 |
| Original browser | 53 | 0 failures |
| Browser repeated through HTTPS forwarding | 53 | 0 failures |
| Budget-refusal browser | 8 | 0 failures |

Totals: **155 Python tests and 114 browser checks**. Model-input and learner-output
isolation passed independently. Refresh/back navigation, incomplete-attempt identity,
assistance after restart, accepted history, idempotency, cooldown and unresolved
financial reservations passed. There were zero real Kimi calls and no real profile
or credential access. Expected negative probes were blocked by the guards.

The actual SDK and upstream bodies measured **2,166 bytes** in Diagnose and
**1,900 bytes** in Intervene, including operational instructions, state and schema.
Their pre-dispatch reservations were USD **0.040290** and **0.039492**. No request
budget increase or content truncation was needed. The maximum configured reservation
remains USD **0.046080** under the stated input estimate and completion contract.

Earlier verification runs exposed a 360-second suite watchdog and two intermittent
original-runtime assertion failures. The watchdog was raised only for suite startup;
the two cases subsequently passed in focused reproductions and in the final complete
run, with their assertions and worker limits unchanged. Measured native conversation
times were 3.6–5.1 seconds; a deadline cause was not established. Failed runs never
produced activation permission. Future launchers must still run fresh certification.

Gate A's report does **not** permit a mock learner server or real-provider activation.
The reproduced original stub certification passed, but its diagnostic JSON cannot
launch a surface; that launcher must perform its own fresh checks. Gate B and live
learner-facing activation remain disabled and need separate explicit approval.
Real tokenizer/invoice bounds and reliable real K3 completion within 2,048 tokens
remain unverified. No ADR or pedagogical-policy conflict required a change.

## Exact implementation manifest

Added:

- `learning_os/surface/kimi_forwarder.py`
- `learning_os/surface/live_transport.py`
- `learning_os/surface/usage.py`
- `learning_os/surface/live_certification.py`
- `tests/learning_os/live_mock.py`
- `tests/learning_os/test_live_transport.py`
- `tests/learning_os/test_live_usage.py`
- `tests/learning_os/live_runtime_checks.py`
- `tests/learning_os/live_browser_checks.cjs`
- `scripts/test-learning-os-kimi-gate-a.ps1`
- `docs/setup/learning-os-kimi-live.md`
- `docs/setup/learning-os-kimi-live-results.json` (generated diagnostic report)

Changed:

- `learning_os/hermes/harness_plugin/adapter.py`
- `learning_os/surface/model_gate.py`
- `learning_os/surface/session.py`
- `learning_os/surface/worker.py`
- `learning_os/surface/server.py`
- `learning_os/surface/index.html`
- `learning_os/surface/certification.py`
- `tests/learning_os/surface_browser_runner.py`
- `tests/learning_os/surface_probe_worker.py`
- `docs/setup/learning-os-surface-results.json` (refreshed from the reproduced original certification)
