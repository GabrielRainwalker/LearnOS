# Offline timeout reliability — 2026-10-14

This change uses the existing Hermes worker → independent request gate → one-shot
credential-owning forwarder. Development uses synthetic credentials and local
HTTPS mocks only. It does not authorize a real smoke or live study, and does not
access the real profile. The historical consumed authority and USD 0.044070
reservation are left intact.

## Inspected layers and recommended values

The previous `httpx.Client(timeout=3)` imposed three-second inactivity budgets on
connect, write, read and pool acquisition. It was not only a connection deadline.
The forwarding subprocess had a 15-second lifetime, the Hermes worker a 45-second
supervisor wait, and `AIAgent` a 20-second run budget. The worker's implicit local
SDK/stale defaults were not aligned to these application bounds.

The pinned installed Hermes exposes provider `request_timeout_seconds` and
`stale_timeout_seconds` through `hermes_cli/timeouts.py`; its non-streaming helpers
use those values. They are now set explicitly in the **temporary isolated worker
configuration**, never the real profile. The actual-agent probe resolves both
to 195 seconds. No Hermes source is modified.

| Layer | Old | Fixed K3 Low budget | Rationale |
|---|---:|---:|---|
| Connection / TLS establishment | 3 s | 10 s | Separate setup from generation |
| Request write inactivity | 3 s | 10 s | Bounded 2,560-byte input, no large upload |
| Connection pool acquisition | 3 s | 1 s | Fresh single-connection client; avoid unexplained waiting |
| Response-header read inactivity | 3 s | 120 s | Allow non-streaming queue, reasoning and required tool generation |
| Response-body read inactivity | 3 s | 15 s | Collect bounded complete JSON; reject stalled partial content |
| Whole forwarding subprocess | 15 s | 180 s | Parent-enforced hard cap, including imports/DNS/TLS and trickling |
| Hermes local gate request / stale wait | implicit defaults | 195 s | Permit forwarder timeout/accounting to finish before SDK cancellation |
| Hermes agent run budget | 20 s | 200 s | Allow one generation and deterministic tool handling |
| Supervisor's worker subprocess wait | 45 s | 210 s | Outer backstop and startup/cleanup headroom |

These are **engineering allowances, not measured K3 Low latency percentiles or
provider latency guarantees**. The selected setup/write/header/body/pool nominal
sum is 156 seconds, leaving 24 seconds inside the 180-second forwarding cap.
Inactivity timeouts can reset on arriving data; the process lifetime prevents a
trickling response from keeping a running supervisor waiting indefinitely. A
DNS resolver may not obey the socket connect timeout; the subprocess cap remains
its backstop. OS process creation/termination and scheduler delays can add overhead.

If the provider flushes headers before generation finishes, the 15-second body
inactivity limit can still expire while it is computing. Offline mocks cannot
establish Moonshot's header/body timing or a production success rate; that behavior
remains a live-certification risk, not a claimed guarantee. Any later calibration
must preserve the total deadline, one-shot authority and existing financial bounds.

The HTTPX/httpcore response-body timeout extension was inspected in the installed
dependencies: `_sync/http11.py` reads `request.extensions['timeout']['read']`
when body iteration begins. The forwarder changes that value after headers,
before iterating bytes. Actual-runtime delayed-body success and body-stall failures
verify it, with those dependencies included in certification fingerprints.

The incoming browser HTTP body timeout remains 10 seconds, browser automation
remains 30 seconds per action and 90 seconds per browser child. They are separate
offline surface controls. The native CLI, live browser and real-provider learner
path remain disabled. Existing Gate A mock forwarding retains its legacy short
3/15/20/45-second fault budgets; this change applies to the 1,024-token Gate B path.

Primary references reviewed without authenticated/model API calls:

- [HTTPX timeout semantics](https://www.python-httpx.org/advanced/timeouts/): read/write limits are inactivity per chunk, not a total request stopwatch.
- [Kimi Chat Completions](https://platform.kimi.ai/docs/api/chat): K3 always reasons and uses explicit `reasoning_effort`; this implementation keeps `low`, required tools and non-streaming.
- [Kimi inference billing](https://platform.kimi.ai/docs/pricing/chat): accounting is based on input/output usage and cache categories, not local waiting duration.

## Spending, dispatch and output boundaries

No token or spending setting is raised. Completion remains **1,024 tokens including
reasoning**, model `kimi-k3`, effort explicitly `low`, one permitted tool,
non-streaming, retries zero, no fallback and one-use authority. The body limit
remains 2,560 bytes. The canonical 2,166-byte wire still reserves **USD 0.044070**;
the maximum application reservation remains **USD 0.047616** below USD 0.05.
No per-second price is introduced. Longer waiting does not itself increase those
admission bounds; actual provider usage/billing and the previously documented
invoice uncertainty remain separate. A timeout never proves generation stopped.

All model traffic still passes the independent exact serialized-request gate.
Timeout settings are transport/worker configuration and do not enter model
messages, tools or serialized upstream bodies. Output remains fully buffered;
partial JSON, reasoning, tool arguments and error strings are never learner output.
Only the deterministic harness can accept actions and create evidence.

Diagnostics distinguish `connect_wait`, `request_write`, `pool_wait`,
`response_header_wait`, `response_body`, `forwarder_process_timeout`,
`forwarder_process_failed` and `worker_process_timeout`. Only allowlisted enums,
bounded integers and known status are retained. No raw exception or partial child
output is interpreted as provider evidence. An expected dead-worker connection
reset now records fixed `worker_disconnected` delivery metadata while preserving
the original denial/accounting; it no longer prints a traceback.

Gate teardown waits for its admitted, bounded forwarding callback to complete
before SQLite/temp state closes. This prevents an unexpectedly killed worker
from leaving an accounting callback writing into closed state. An intentionally
inverted **private mock** deadline tests this ordering. The 210-second worker wait
is not a separate hard limit on all cleanup: unexpected early worker death can
require draining the remaining bounded forwarder lifetime and SQLite lock waits.

The hard forwarding limit is enforced by the running supervisor's
`subprocess.run`: timeout kills and reaps its child, retains uncertain spending,
and never retries. If the **entire supervisor is killed by the OS**, its watchdog
cannot be assumed to run and an already launched child/request may remain in
flight. Consumed authority and active spending records still prevent redispatch
after restart; no claim is made that process death cancels remote generation or
charges. An OS job/sandbox or durable per-stage recovery system is not added.

The original real journal is inspected only read-only/hash-only. Its digest is
`6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7`;
authority remains consumed and its reservation/dispatch identity is unchanged.
No reconciliation, rearming or replacement identity is implemented.

## Offline regression strategy and observed results

The [baseline certification](learning-os-timeout-baseline-results.json) preserved
202 passing Python tests and 126 browser/renderer checks. The new delayed-header
test first failed under the old budgets:
[before-fix result](learning-os-timeout-before-fix.json).

The new production budgets accepted a **16-second header delay plus four-second
body delay** through the actual installed `AIAgent` loop. Header/body inactivity
faults remain fail-closed: [targeted results](learning-os-timeout-after-fix.json).
Additional actual-runtime/local-mock checks cover partial body stalls, truncated
disconnects, body trickling, killing the actual forwarder after the mock received
its request, worker deadline before forwarder completion, restart denial of
consumed authority, and resolved installed SDK/stale configuration:
[fault results](learning-os-timeout-fault-results.json).
The worker-deadline regression was rerun after sanitizing the observed delivery
connection reset: [supervisor result](learning-os-timeout-supervisor-results.json).

Short fault budgets can only be supplied through the private `_OfflineSmokePermit`
with a validated local mock target. They may only shorten fixed values; NaN,
infinity, zero, booleans, strings, unknown fields and increased values are denied.
The production permit rejects overrides, the real forwarder rejects override
fields, and the launcher exposes no timeout flags. Existing timeout regression
cases use explicit short local fault caps; they are not skipped or converted into
success. The delayed-success regression uses the full production policy.

## Changed files in this task

Added: `learning_os/surface/timeout_policy.py`.

Modified: `learning_os/surface/kimi_forwarder.py`,
`learning_os/surface/smoke_transport.py`, `learning_os/surface/smoke_diagnostics.py`,
`learning_os/surface/worker.py`, `learning_os/surface/session.py`,
`learning_os/surface/model_gate.py`, `tests/learning_os/live_mock.py`,
`tests/learning_os/smoke_runtime_checks.py`, `tests/learning_os/test_smoke.py`,
`tests/learning_os/surface_probe_worker.py`.

Added setup artifacts: this document, `learning-os-timeout-baseline-results.json`,
`learning-os-timeout-before-fix.json`, `learning-os-timeout-after-fix.json`,
`learning-os-timeout-fault-results.json`, `learning-os-timeout-supervisor-results.json`.
Final certification refreshes the three existing surface/Gate A/Gate B result
JSON files and adds a link in `learning-os-kimi-smoke.md`. Prior task changes are
preserved. No harness, ADR, skill, fixture, reference, real journal/profile or
installed runtime source is modified.

## Complete mandatory certification

The unchanged `scripts/test-learning-os-kimi-gate-b.ps1` offline launcher exited
**0**, without real-smoke authorization flags, against installed Hermes commit
`eb8d21f482142c236550762ebdb5df4004c39696`. All relevant before/after application,
runtime, configuration, skill, SDK and browser fingerprints matched. The final
application digest is:

```text
ad599e8ada33db78d202fade06641217c59744b11067e2b62171ddc0e018d48a
```

| Mandatory suite | Passed | Failures / errors / skips |
|---|---:|---|
| Original core + installed-Hermes boundary | 46 | 0 / 0 / 0 |
| Surface units | 37 | 0 / 0 / 0 |
| Original actual Hermes loop | 21 | 0 / 0 / 0 |
| Gate A units/security | 30 | 0 / 0 / 0 |
| Gate A actual-runtime/HTTPS integration | 26 | 0 / 0 / 0 |
| Gate B units (22 existing + 6 new) | 28 | 0 / 0 / 0 |
| Gate B runtime (20 existing + 7 new) | 27 | 0 / 0 / 0 |
| Original browser checks | 53 | 0 failures |
| Forwarded browser checks | 53 | 0 failures |
| Budget-refusal browser checks | 8 | 0 failures |
| Renderer checks | 12 | 0 failures |

Total: **215 Python tests and 126 browser/renderer checks**. All 202 prior Python
tests and all browser checks are preserved. Model-input and learner-output
isolation passed independently. The complete run passed delayed-response
acceptance, partial-body failures, trickling bounds, actual forwarder termination,
supervisor timeout/drain, explicit installed timeouts, restart, idempotency,
mastery, credential isolation, unauthorized paths and no-retry protections.

See the [complete offline report](learning-os-kimi-smoke-results.json), with
refreshed [Gate A](learning-os-kimi-live-results.json) and
[surface](learning-os-surface-results.json) reports. Reports remain diagnostic
only; they cannot authorize dispatch. A final application digest matches after
documentation/report refreshes.

Read-only SQLite integrity returned `ok`. The original journal's final hash
matches its original SHA-256 above; the sole reservation remains unresolved,
reserved amount 44,070 micro-USD, same dispatch identity and timestamps, no usage
or cost, and authority consumed. **Zero additional real Kimi calls**, no real
profile/key access and no live activation occurred. Offline certification does
not validate real K3 latency, invoice bounds, cancellation or the historical
indeterminate dispatch; those risks remain. No further real dispatch is permitted
by this task.
