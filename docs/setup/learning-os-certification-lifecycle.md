# Offline certification execution and Windows cleanup

Scope: offline certification of the existing canonical-ID integration. No real
Kimi request, real profile/key access, smoke launcher, production grant,
reservation mutation or learner-facing activation is permitted by this runner.
The deterministic harness, policy, ADRs, skills and learning materials are intact.

## Proven failure sequence

The historical aggregate timeout occurred in
`SmokeRuntimeTests.test_validation_json_in_prose`, after 34 of 57 methods had
completed. `smoke_launcher.certify_smoke` applied a 600-second timeout to the
entire sequential suite, including a fresh installed-Hermes process, plugin
initialization, local SDK/HTTPS forwarding and cleanup for each method.
`subprocess.run` killed its immediate suite child on expiry. It did not own or
terminate the child’s isolated Hermes descendants. The enclosing
`TemporaryDirectory` then attempted to remove `core.db` while a descendant still
owned its SQLite connection. Cleanup raised `PermissionError [WinError 32]`,
masking the primary `TimeoutExpired` through exception chaining.

The historical worker PID and per-test timing were not retained. They cannot be
retroactively recovered. The active method and outer deadline are known from the
terminal traceback; the exact historical host-scheduling slowdown is unknown.
Prior complete timings (533.037 s for all 57 methods) and the interrupted run
(600 s for 34 completed methods) demonstrate why the aggregate cap was brittle.
Other independent suites also slowed substantially, so this is not evidence that
the JSON-in-prose predicate itself deadlocked.

The exact active method was profiled through the real installed Hermes and local
HTTPS mock. It passed in **10.813 s**; a valid-call control passed in **9.547 s**.
The first case measured 1.284 s runtime/plugin preparation, 2.523 s AIAgent
initialization, 3.135 s conversation, and a 1.250 s forwarder subprocess (which
overlaps the conversation). The worker lasted 9.984 s; remaining test time
includes fixture and server teardown. Both worker and forwarder exited 0.
See `learning-os-certification-profile.json`. This reproduces healthy finite
progress, not a persistent application deadlock. It does not invent missing
historical timings or establish the underlying OS resource cause.

## Resource ownership proof

The Windows regression recreates the exact process relationship with synthetic
SQLite data. A suite-like parent launches a child holding `BEGIN IMMEDIATE` on
`core.db`. Killing only the parent leaves that child alive. Windows Restart
Manager identifies the child PID as the file owner, and unlink raises WinError
32. Terminating the whole Job and waiting on the actual process handles removes
the owner; unlink then succeeds immediately.

One reproduction identified parent PID 17112 and SQLite-owner PID 13676; later
regressions use new PIDs and record them in the stage telemetry. These are
synthetic reproduction PIDs, not claimed historical PIDs. The proof also exposed
that a Job reporting zero active PIDs can precede completed kernel resource
release. The implementation therefore waits for descendant process handles to
signal, rather than assuming that an empty membership list alone permits delete.

The harness Store already commits/rolls back transactions in its context manager
and closes its connection in `close()`. The worker closes Harness and Hermes
SessionDB in `finally`. No change to transaction semantics or mastery storage was
needed: killing the wrong process bypassed the owning worker’s lifetime.

## Correction

The offline runner builds an exhaustive ordered inventory from the existing unit
modules and the actual runtime test classes. Every original test remains. Each
runtime suite is partitioned into deterministic batches of at most five methods.
Each batch retains a **600-second** aggregate cap. No provider, HTTP, worker,
agent, browser, rate-limit, output-token or spending limit is increased. The
original isolated eight Hermes-boundary probes keep their existing deadline.

Each stage starts a waiting Python test host. Before releasing its stdin barrier,
the supervisor assigns it to a Windows Job with kill-on-close and no breakaway
permission. Actual AIAgent workers, forwarders and browser children remain its
descendants. No agent loop is substituted. On timeout the supervisor records the
active test, descendant PIDs and synthetic database owners; it terminates the
Job, waits on every captured process handle, drains/closes pipes and releases
handles. Only then can it remove the temporary directory. Primary and cleanup
errors are separate structured fields; a cleanup failure cannot turn a timeout
into success or replace the primary diagnostic.

On normal completion the Job must drain and all handles must signal too. Any
nonzero exit, timeout, missing result, unexecuted/running/skipped/failed test,
unexpected descendant, failed handle join or failed directory removal rejects
the stage. An absent, reordered, duplicate, stale or incomplete stage rejects the
aggregate. Existing JSON reports never supply a stage or an activation permit.

All stages run sequentially. Fresh application content hashes, both skill
hashes, and runtime/dependency file inventory/identity/size/mtime are checked
between stages. Full content fingerprints of application, installed Hermes,
dependencies, interpreters, TLS/timezone data, browser, driver and configuration
are computed at both aggregate boundaries and must match. Every stage is bound
to that complete snapshot digest. Arbitrary malicious modification and restoration
of trusted local files by the machine owner remains outside the existing trust
model; this is not an OS integrity attestation against the owner.

Per-test timing and outcome, subprocess role/PID/exit/timing, timeout stages and
bounded forwarder diagnostics are retained. Tracebacks preserve file/function/
line and exception type, excluding exception values, source lines, arguments and
locals. Raw subprocess stdout/stderr are drained privately and represented by
hashes; model text, reasoning and credentials are never persisted as diagnostics.
The numerical timing fields added to the private worker envelope never enter
model requests or learner/browser responses.

## Canonical-ID and historical boundaries

All canonical selector, validator, actual-Hermes, negative leakage, source-closed,
H0–H4, phase, assistance, mastery, replay, spending and restart checks remain
mandatory. No action catalogue or allowed ID is expanded using model data. The
existing canonical text remains owned by the harness.

The first, second and third production journals and historical smoke reports are
checked against the prior byte hashes before and after certification. The first
USD 0.044070 unknown hold and second/third settled USD 0.006378 / USD 0.006543
records remain unchanged. All historical grants remain consumed; no fourth
authorization is introduced. Even a passing offline aggregate returns no real
provider or learner-facing activation capability.

## Reproduction and changed files

Run the existing `scripts/test-learning-os-instruction-selection.ps1` with the
same seven CorePython, Hermes and browser arguments. It now uses the staged
offline runner. No authorization switch or real-smoke launcher is involved.
The aggregate is `learning-os-instruction-selection-results.json`; each executed
stage has a diagnostic file under `learning-os-offline-stage-results/`.

Added implementation/test files:

- `learning_os/surface/process_tree.py`
- `learning_os/surface/offline_stages.py`
- `tests/learning_os/stage_worker.py`
- `tests/learning_os/stage_fixture.py`
- `tests/learning_os/test_offline_stages.py`

Changed:

- `learning_os/surface/instruction_certification.py`: staged execution, fixed
  diagnostic destination checked before writing, no activation permit.
- `learning_os/surface/worker.py`: numeric private preparation/init/conversation
  timing only; no request, authorization or output-policy change.
- `tests/learning_os/runtime_checks.py`: timing for the original eight probes.
- `tests/learning_os/surface_runtime_checks.py`: explicit test selection with
  unchanged default full inventory.
- `docs/setup/learning-os-instruction-selection-results.json`: fresh results.

This document, the profiling evidence and per-stage JSON files are new diagnostic
artifacts. Earlier uncommitted work and historical reports are preserved.

## Completed certification

The fresh aggregate completed successfully with **54 executed stages**, **443
Python tests** and **126 browser/renderer checks**. Every row below has zero
failures, errors and skips. Seconds are measured stage elapsed time, summed for
partitioned runtime suites; they exclude between-stage fingerprint checks.

| Executed suite | Tests/checks | Seconds |
| --- | ---: | ---: |
| Original core/adapter + isolated Hermes boundary | 46 (38 + 8) | 6.093 |
| Authorization unit | 4 | 0.375 |
| Surface unit | 24 | 1.094 |
| Activation unit | 4 | 0.422 |
| Browser runner unit | 5 | 0.968 |
| Gate A usage unit | 18 | 0.859 |
| Gate A transport unit | 12 | 0.594 |
| Gate B smoke unit | 28 | 1.297 |
| Response validation unit | 34 | 0.282 |
| Second-grant unit | 35 | 2.562 |
| Third-grant unit | 23 | 2.750 |
| Canonical instruction selector/validator | 17 | 0.953 |
| Certification lifecycle/aggregate regressions | 11 | 2.922 |
| Actual Hermes surface runtime | 21 | 234.702 |
| Actual Hermes Gate A runtime | 26 | 260.983 |
| Actual Hermes Gate B runtime | 57 | 571.157 |
| Actual Hermes second-grant runtime | 19 | 168.391 |
| Actual Hermes third-grant runtime | 59 | 586.798 |
| Original browser + renderer | 53 + 6 | 31.609 |
| Forwarded browser + renderer | 61 + 6 | 69.422 |

All 54 stage roots exited 0, with no stage timeout, surviving Job member, failed
handle join, cleanup error or remaining scratch directory. Deliberately killed
children in negative lifecycle tests have their expected nonzero exits recorded;
these are not hidden stage failures. The longest runtime partition was 70.937 s.
Total stage elapsed time was 1944.233 s, plus application/dependency inventory
and full-content fingerprint work outside the stages.

The formerly interrupted `test_validation_json_in_prose` also passed in the full
run in **9.579 s**. Its enclosing stage lasted 49.578 s. This is additional evidence
of finite progress, not a claim to have recovered the historical worker PID or
its unrecorded timings. The full-run Windows ownership proof identified killed
suite-parent PID 12276 and surviving SQLite-owner PID 14672; Restart Manager
independently identified 14672 before termination and handle join released it.

Model-input isolation and learner-output isolation passed independently, including
actual installed AIAgent/SDK/HTTPS-mock paths, canonical-ID acceptance/rejection,
browser output, source/history removal, mastery, replay/restart, spending and
journal checks. No fake agent loop or real provider transport supplied results.

Full before/after content fingerprints matched. Principal SHA-256 values:

- Application: `45bd980c7d245b1e9b0c00fe003b2fa4ef498d1cf339e1e11955c9d7996a7fcc`
- Hermes code: `051ebe2eeccde8fe6694629b57011c09445462f09df750bedfdc56236aed4f80`
- Dependencies: `0cfdfa21b42076cc5c7e412b3941cdd40822cc8b96fcd9cfc11409cf4802c437`
- Snapshot binding: `57d800b361f761e716c57816a8ccda9541cef51b0cdd28e508821de0572928b5`
- Hermes commit: `eb8d21f482142c236550762ebdb5df4004c39696`

The aggregate JSON contains all 18 fingerprint values, the exact mandatory test
inventory, every executed test identity/outcome/timing, subprocess exits,
sanitized diagnostics and browser results. Each of its 54 stage records has a
matching per-stage diagnostic JSON. The original three production databases and
three historical smoke reports matched their prior byte hashes before and after
the run. The USD 0.044070 unresolved hold and USD 0.006378 / USD 0.006543 settled
records, dispatch identities and consumed grants remain intact.

Result: `offline_passed: true`, `real_kimi_calls: 0`,
`real_profile_access: false`, `fourth_grant_permitted: false`,
`live_activation_permitted: false`. There is no remaining blocker to this offline
certification. The old host-scheduling slowdown remains retrospectively unknown;
live-provider and learner-facing activation are not certified or enabled by this
result. Existing JSON files still cannot confer authorization or activation.
