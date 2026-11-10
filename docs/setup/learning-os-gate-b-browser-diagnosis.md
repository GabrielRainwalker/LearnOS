# Gate B preflight browser diagnosis — 2026-10-14

This investigation uses local HTTPS mocks, synthetic credentials, temporary
SQLite state and the installed Hermes commit
`eb8d21f482142c236550762ebdb5df4004c39696`. No real Kimi request, real profile
access, credential loading, smoke authorization or learner activation is permitted
by this investigation.

## Reproduction and limits of the historical evidence

The unchanged Gate A browser runner was invoked in isolation with the same Python,
Node, Playwright and Edge paths used by the failed launcher. One initial run
passed 61 checks; the repeat failed. The first failing Node process exited **1**
after **31.344 seconds**, with empty stdout and this stderr:

```text
locator.click: Timeout 30000ms exceeded.
  waiting for locator('#submit')
  locator resolved to <button id="submit" type="submit">Enviar tentativa</button>
  waiting for element to be visible, enabled and stable
    at fill (.../surface_browser_checks.cjs:35:37)
    at async .../surface_browser_checks.cjs:39:7
```

[The complete traceback, stderr and process result](learning-os-browser-diagnostics.json)
include a secondary `PermissionError: [WinError 32]` deleting the still-open
`journal.db`. No generation occurred before the initial click timeout.

The [original failed preflight report](learning-os-kimi-browser-failed-preflight.json)
retained only the exception type and blocker. It discarded the original traceback
and check name. Consequently the exact check in that historical execution cannot
be recovered. The failures below were reproduced on this environment; their
association with that particular historical execution is not provable.

## Infrastructure cause: stalled headless Edge animation frames

Edge `155.0.4283.45` at
`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`, with Playwright
`1.62.1`, intermittently stopped delivering animation frames while ordinary
JavaScript timers continued. A standalone in-memory page reproduced the normal
offscreen-click timeout without Hermes, SQLite, a local server or model traffic:
**zero animation frames and 100 timer callbacks in five seconds**. The probe
process exited 0 because it recorded the failed experiment as JSON; `ok:false`
is a failed experiment, not acceptance.

A separate capture showed `waitForFunction` timing out while its public DOM
condition was already true. The page was visible and focused, the submit button
was enabled, and the rectangle was nonzero. These observations locate the failure
in the renderer frame path rather than a hidden/disabled UI control or model delay.
The underlying graphics-driver/display cause is not established.

`--disable-frame-rate-limit` passed small probes but still failed the complete
browser workflow, including a `#continue` click timeout. It is **not** retained.
The final change adds only **`--disable-gpu` on Windows**, using software rendering.
Normal Playwright actionability, animation-frame polling, CSP, external-route
refusal, service-worker refusal and all application assertions remain intact.
There are no forced clicks, browser retries, larger timeouts or skipped checks.

Before full certification, the single-flag fix passed three isolated forwarded
browser runs: ordinary ordering, after the same in-process unit suites, and with
a controlled 500 ms refresh delay. Each passed **61 existing checks plus six new
renderer checks**; every Node child exited 0 with empty stderr.

Evidence:

- [Minimal renderer/timer measurements](learning-os-edge-scheduler-diagnostics.json).
- [Repeated baseline/frame-limit experiments](learning-os-edge-ab-diagnostics.json).
- [Ready DOM despite stalled polling](learning-os-browser-dom-diagnostics.json).
- [Intermediate frame-limit failures](learning-os-browser-postfix-diagnostics.json).
- [Intermediate combined-flags experiment](learning-os-browser-software-diagnostics.json).
- [Final single-flag results](learning-os-browser-gpu-only-diagnostics.json).

## Test code defects: refresh ordering and cleanup

The budget-refusal browser test waited for receipt feedback, then immediately
asserted `Diagnose · none`. The application displays that feedback **before**
awaiting its public-state refresh and clearing busy state. Delaying only the
public `/api/session` GET by 500 ms reproduced this precise failure:

```text
AssertionError [ERR_ASSERTION]: failed_attempt_still_unassisted
    at check (.../live_browser_checks.cjs:7:35)
    at .../live_browser_checks.cjs:27:5
```

The Node process exited **1** after **9.563 seconds**. This was a test synchronization
defect, not an assistance or mastery regression. The test now waits for the same
receipt **and the Stop control to become enabled**, which occurs after the existing
UI operation completes. Every state, hint, persistence and leakage assertion is
preserved. The offline budget fixture now always includes the 500 ms delay to
regress this ordering. No browser application or pedagogical policy was changed.
The exact assertion is in the intermediate-failures JSON above. The separate
[early delay experiment](learning-os-browser-race-reproduction.txt) hit a renderer
click timeout first; it alone is not evidence of the assertion race.

The forwarded browser runner previously closed its ledger only on success.
An `ExitStack` now closes it before temporary-directory cleanup on every exit.
Five unit regressions cover real SQLite handle cleanup, preservation of the
original failure, nonzero child exit/output, timeout partial output, and rejection
of malformed/incomplete success reports. Cleanup errors are not ignored.

Both certification layers now retain the complete exception chain and structured
Node phase, script, exit code, stdout, stderr and elapsed time in the operator
diagnostic report. These offline diagnostics never enter learner-facing routes.

## Ordering, resource and process investigation

The failure occurred in isolation and after unit tests; software rendering passed
both orderings. The minimal page reproduced it without agent/server resources.
No browser-startup, port-binding or fixture-state failure was observed. There is
no evidence that Hermes contention or test ordering causes it. No test Edge
process remained after the reproduced failures or successes. Long-lived Codex
Node processes were identified as unrelated and left running.

During deliberately delayed navigation an obsolete public GET can be cancelled
with Windows `ConnectionAbortedError`/10053. This server stderr was observed while
browser acceptance still passed; it is not counted as a passed check or suppressed.

## Changed-file manifest

Modified code:

- `learning_os/surface/certification.py`: new runner regressions and full failure diagnostics.
- `learning_os/surface/live_certification.py`: delayed public-refresh fixture, shared child runner and full diagnostics.
- `tests/learning_os/surface_browser_runner.py`: strict child reports, diagnostics and ledger cleanup.
- `tests/learning_os/surface_browser_checks.cjs`: shared Windows rendering configuration.
- `tests/learning_os/live_browser_checks.cjs`: rendering configuration and completed-operation synchronization.

Added code:

- `tests/learning_os/browser_support.cjs`: Windows-only software-rendering argument.
- `tests/learning_os/browser_renderer_checks.cjs`: three fresh browsers, two real animation frames and a normal offscreen click in each (six checks).
- `tests/learning_os/test_browser_runner.py`: five failure/cleanup regressions.

Added diagnostic/document files:

- This diagnosis document.
- `learning-os-kimi-browser-failed-preflight.json`.
- `learning-os-browser-diagnostics.json`.
- `learning-os-browser-dom-diagnostics.json`.
- `learning-os-browser-gpu-only-diagnostics.json`.
- `learning-os-browser-postfix-diagnostics.json`.
- `learning-os-browser-race-reproduction.txt`.
- `learning-os-browser-software-diagnostics.json`.
- `learning-os-edge-ab-diagnostics.json`.
- `learning-os-edge-scheduler-diagnostics.json`.

Final certification refreshes the three existing setup result JSON files and adds
a diagnosis link to `learning-os-kimi-smoke.md`. Existing harness, browser app,
PowerShell launchers, provider/credential implementation, ADRs, skills, fixtures,
reference repositories and learning materials remain unchanged.

## Final mandatory offline certification

The unchanged `scripts/test-learning-os-kimi-gate-b.ps1` offline launcher exited
**0**, using the same runtime/browser paths as the failed preflight, without real
authorization switches. Every before/after runtime, code, configuration, skill and
browser fingerprint matched. The final application digest is:

```text
c7453ab0527808869b4bdf273750e48db0072b28eef17d83dff5b3dbb3181673
```

| Suite | Passed | Failures / errors / skips |
|---|---:|---|
| Original regressions (38 core + 8 Hermes boundary) | 46 | 0 / 0 / 0 |
| Surface units (32 existing + 5 new runner regressions) | 37 | 0 / 0 / 0 |
| Surface actual Hermes loop | 21 | 0 / 0 / 0 |
| Gate A units/security | 30 | 0 / 0 / 0 |
| Gate A actual-runtime/HTTPS integration | 26 | 0 / 0 / 0 |
| Gate B offline units/security | 17 | 0 / 0 / 0 |
| Gate B offline actual-runtime/HTTPS integration | 17 | 0 / 0 / 0 |
| Original browser | 53 | 0 failures |
| Forwarded browser | 53 | 0 failures |
| Budget-refusal browser with 500 ms refresh delay | 8 | 0 failures |
| New renderer checks (6 in each browser suite) | 12 | 0 failures |

Total: **194 Python tests and 126 browser/renderer checks**, preserving all 189
existing Python tests and 114 existing browser checks. Input-context isolation and
learner-visible-output isolation passed independently. Restart, idempotency,
budget/refusal, authorization, auxiliary-path denial and negative leakage checks
passed. No test was skipped or silently marked successful.

The [complete smoke offline report](learning-os-kimi-smoke-results.json),
[nested Gate A report](learning-os-kimi-live-results.json) and
[surface report](learning-os-surface-results.json) record the results. The original
browser count fields retain their previous meanings (53 and 61); each suite's
`renderer.renderer_checks` records six additional checks separately. Reports are
diagnostic evidence only and cannot authorize a launcher.

No test Edge or Python process remained after certification. Existing Codex Node
processes were left untouched. The real `.learning-os-gate-b` journal was not
created. Real Kimi calls **0**, real profile access **false**, live activation
**false**. No provider or credential-handling code was changed.

The original Gate B launcher remains unchanged and its fresh offline preflight
now passes on this environment. A future real smoke still requires separate
explicit approval and the existing interactive authorization; no real request is
authorized by this diagnostic task. Existing billing uncertainty, pricing expiry,
single-use journal and provider latency limitations remain unchanged. This is not
live-provider or full Learning_OS V1 certification.
