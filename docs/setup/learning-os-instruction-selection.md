# Canonical instruction rejection — offline diagnosis and correction

Reviewed 2026-10-16. No real provider request, credential/profile access, smoke
launcher execution, authorization issuance, reconciliation or live activation.
The installed Hermes runtime remains pinned to
`eb8d21f482142c236550762ebdb5df4004c39696`.

## Demonstrated historical facts and limits

The preserved third-smoke report records HTTP 200, finish reason `tool_calls`,
one expected function, schema-valid arguments, no assistant prose,
`instruction_canonical`, settled estimated cost USD 0.006543 and no accepted
harness action/mastery changes. Neither the rejected instruction, action tuple,
tool arguments nor reasoning was retained. They cannot be reconstructed from
token counters or response metadata. No rejected text is claimed here.

The exact rejecting predicate is in `response_validation.validate_tool_reply`:

```python
turn.instruction != canonical_instruction(turn.action_kind, turn.hint_level)
```

A `KeyError` from the same canonical lookup also produces
`instruction_canonical`. Therefore the historical category proves either a
literal mismatch or an action without a canonical template; it does **not** prove
which action or sentence was emitted, whether it was pedagogically unsafe, or
whether punctuation alone caused rejection. `arguments_valid: true` means only
that `TutorTurn.parse` accepted the fields/enums/types, not state authorization.

Exact comparison includes Unicode spelling/accents, punctuation, capitalization,
whitespace and formatting. No trimming, case folding, translation or paraphrase
is accepted. Tests demonstrate an extra space, a missing full stop, translation,
and a schema-valid `attempt` action all yield that same historical category.

The harness separately checks the same equality in `_validate`, with
`noncanonical_instruction` as its code. Other checks precede it: current phase,
authorized action, failed attempt/diagnosis, no reveal, matching assistance and
no downgrade. The numeric verifier and mastery-slot writer are independent.

## Why the prompt/schema was brittle

`projection.build_request` included operational instructions, public phase,
failed quantity names and (only after an incorrect attempt) literal H0–H4
`permitted_instructions`. It described a canonical action but did not require
verbatim copying in a constrained field. `TutorTurn.schema` allowed any nonempty
`instruction` string up to 8,000 characters and exposed the broad phase/action
enums independently. Those are valid internal types, but a much broader model
wire contract than the narrow Ponder policy accepts.

For the canonical fixture, a Diagnose/H2/sem_execucao action must use exactly:
“Use a relação entre theta e o ângulo reportado pelo difratômetro.” Other
authorized templates are the existing H0–H4 strings, retry
“Apresente sua nova conta.” and stop “Encerre esta tentativa.” All remain defined
only by `learning_os.harness.policy.canonical_instruction`; none was changed.

H0–H4 and action labels already identified policy choices, but no separate
canonical-instruction wire identifier existed. The correction reuses those
labels as a small adapter representation, rather than adding domain content.

The internal `TutorTurn` text contract and policy are conceptually aligned.
Requiring the model to reproduce that text exactly was the unnecessarily
brittle integration. The historical response may still have represented a real
unauthorized action; missing arguments prevent deciding retrospectively.

## Why `invalid_turn` was misleading

The forwarder settled valid usage, rejected the response, and returned a gate
failure without delivering a model tool call. `worker.run_agent` nevertheless
called `harness.propose` with the runtime final text when no accepted action or
prior violation existed. That synthetic non-object proposal created
`invalid_turn`. Thus the historical harness code does not establish that the
rejected provider arguments reached or were judged by the harness.

The smoke worker now avoids that final-text fallback. Actual tool calls still
use the plugin guard and harness. Offline legacy loop tests retain their existing
bounded invalid-output policy. New actual-Hermes tests require no harness
violation for a response rejected at the forwarder, and independently demonstrate
a real `wrong_phase` harness rejection after a state change.

## Correction: state-limited ID selection, deterministic text

Every K3 request projected by `k3_request`, including Gate A mocks and the
existing smoke forwarder, now exposes only:

```json
{"instruction_id":"hint:H2","diagnosis":"sem_execucao"}
```

The schema requires exactly these two fields, forbids extras and enumerates
currently allowed IDs. Literal `instruction`, notes, phase, hint-level overrides,
sources and mastery fields are forbidden. Stable wire IDs are `hint:H0` through
`hint:H4`, `retry`, and `stop`. Stop uses diagnosis `none`; all intervention
choices require an existing diagnosis enum. No model-provided text is repaired.

The request projection derives choices from harness-owned public state:

- Closed/incomplete attempt: stop only, with no teaching/hints/formulas added.
- Incorrect Diagnose: stop and H0–H4 at or above the current assistance level.
- Incorrect Intervene: stop or retry, retaining current assistance.
- A correct Diagnose attempt cannot authorize hints or retry.

Authorized post-failure choices include the existing canonical text to support
selection. No gold, reference numbers, tolerances, private verifier data or
mastery records are added. Learner-authored material retains its existing
provenance. The complete serialized request still passes independent admission.

The strict response validator resolves the selected ID against the bound request
and builds a canonical internal `TutorTurn` using the harness template function.
Unknown/stale/modified IDs and malformed arguments are rejected; extra tools,
missing tools, truncation and unsupported envelopes remain rejected. There is no
prose/JSON recovery or free-text normalization. `selection_not_authorized` is a
bounded response-contract diagnostic, not a claimed harness verdict.

The credential-owning forwarder emits only a fixed safe selection DTO, without
provider content, reasoning, IDs or arguments. The plugin guard resolves it for
harness preview, issues an exact argument/identity-bound ticket, and the handler
resolves again after consuming that ticket. Only then does the unchanged harness
transaction validate current state and persist its canonical accepted text.
The browser continues to read only accepted instructions from SQLite.

Pinned Hermes behavior is respected:

- Its Moonshot sanitizer removes null scalar enum values. The wire diagnosis
  enum explicitly uses string `none`, mapped to internal `None` only for stop.
- Its modify hook merges argument fields. The ticket therefore preserves the
  two-field ID payload; expanding it to a text object inside that hook would
  leave merged fields and fail exact authorization. Expansion occurs only inside
  the authorized handler, followed by the existing transactional policy checks.

Original harness/adapter probe contracts and the legacy offline surface retain
their strict literal `TutorTurn` compatibility. They do not provide a bypass on
the K3 forwarding path, which always supplies the bound selection request to the
validator. Tests cover rejection of a full literal turn on that path.

This implements option B for the narrow existing Ponder integration. It changes
neither general V1 pedagogy nor the internal `TutorTurn` contract. ADR-002 and
ADR-010 remain intact: the tutor selects an allowed action/diagnosis; the harness
owns consequences and accepted text. No ADR, skill, fixture, learning material,
Hermes source, numeric verifier, mastery writer or SQLite schema was changed.

## Immutable history and accounting

The [read-only evidence](learning-os-instruction-selection-evidence.json) records
hashes and safe accounting metadata for all three existing production journals
and hashes of the three existing smoke reports. Historical report files are
never used as certification authority or overwritten by the new runner.

| Journal | Preserved state | Amount |
|---|---|---:|
| surface.sqlite3 | original grant consumed, unresolved hold | USD 0.044070 |
| second.sqlite3 | grant consumed, settled estimate | USD 0.006378 |
| third.sqlite3 | final grant consumed, settled estimate | USD 0.006543 |

Known lifetime session exposure remains USD 0.056991. The first hold is not
reclassified, released or reconciled. All spending/rate/count/timezone policies,
usage accounting, crash recovery and dispatch identities remain unchanged.
Existing final-journal presence blocks another final launch, and ordinal 4
remains unsupported. This task creates no new production grant or reservation.
Application estimates still do not prove an absolute provider invoice cap.

## Reproduction and files

Use `scripts/test-learning-os-instruction-selection.ps1` with the same seven
runtime/browser arguments used for prior offline certification. It has no smoke
switches or activation mode. It calls certification functions only, discards the
returned in-memory permit, and writes a separate
`docs/setup/learning-os-instruction-selection-results.json`. It also checks
historical journal/report hashes before and after certification.

Added:

- `learning_os/surface/instruction_selection.py`
- `learning_os/surface/instruction_certification.py`
- `tests/learning_os/test_instruction_selection.py`
- `scripts/test-learning-os-instruction-selection.ps1`
- `docs/setup/learning-os-instruction-selection.md`
- `docs/setup/learning-os-instruction-selection-evidence.json`
- `docs/setup/learning-os-instruction-selection-results.json`
- `docs/setup/learning-os-instruction-selection-browser-failed.json`
- `docs/setup/learning-os-instruction-selection-browser-recheck.json`

Changed:

- `learning_os/surface/live_transport.py`: K3 model-facing projection.
- `learning_os/surface/response_validation.py`: bound selection resolution; legacy
  literal predicate retained for the original offline probes.
- `learning_os/surface/kimi_forwarder.py`: same validator receives actual bound
  request; safe two-field output DTO.
- `learning_os/hermes/harness_plugin/adapter.py`: selection preview and ticketed
  resolution, preserving actual-loop/direct-dispatch authorization.
- `learning_os/surface/worker.py`: no synthetic final-text violation on a smoke
  transport/forwarder rejection.
- `tests/learning_os/live_mock.py`: provider fixture uses advertised ID contract.
- `tests/learning_os/test_response_validation.py`: existing negative scenarios
  exercise either legacy text or new wire contract explicitly.
- `tests/learning_os/smoke_runtime_checks.py`: existing response scenarios use
  IDs; encoded envelope stripping remains tested on accepted selections.
- `tests/learning_os/second_runtime_checks.py`: same encoded-envelope check and
  bounded failure diagnostics; timeout reservation checked against actual wire
  bytes, independently retaining the historical unknown hold.
- `tests/learning_os/third_runtime_checks.py`: genuine stale-state harness
  rejection plus literal/encoded-notes and unauthorized-selection negatives.

The encoded tool-notes case now rejects an unsupported argument instead of
stripping an accepted free-text field. A new end-to-end negative covers that
case; accepted envelope prose/reasoning stripping remains tested. Existing test
methods and their security requirements are preserved.

Continue development with offline ID-selection scenarios, state/assistance
regressions and browser recovery checks. No further live provider call is needed
to validate deterministic policy or this representation change. Actual K3
compliance with the new ID schema remains untested and must not be claimed.

The first complete run stopped at the second-grant timeout assertion: its new
reservation was correctly 41,622 micro-USD for the new 1,894-byte request, but
the test assumed it equaled the historical 44,070 micro-USD reservation for the
old 2,166-byte request. The corrected assertion uses the unchanged conservative
formula against captured wire bytes and separately verifies the old unresolved
hold remains 44,070. No budget, rate, timeout or accounting rule changed. The
partial run is not considered certification; a fresh full run is required.

A subsequent complete attempt passed all 26 Gate A runtime checks but stopped
at Edge startup in the budget-browser phase. Edge exited with code 0 before
connecting Playwright (Node exited 1), reporting a Windows token/path error
0x3F0 and “DevTools remote debugging requires a non-default data directory”,
despite the explicit isolated temporary `--user-data-dir`. The complete
traceback/stderr and phase are retained separately in
`learning-os-instruction-selection-browser-failed.json`. The unchanged isolated
browser rerun passed all 61 forwarded browser/budget checks and 6 renderer
checks; its result is `learning-os-instruction-selection-browser-recheck.json`.
This is an intermittent native-browser startup failure, not a demonstrated
instruction-selection, security-assertion or application defect. Its underlying
Windows cause is not established. No browser setting, security check or timeout
was changed, and the failed attempt is not treated as certification.

## Final status: correction implemented; full certification blocked

The final complete attempt passed the original core/adapter 38 tests, installed
Hermes boundary 8, surface units 37, surface actual-runtime 21, Gate A units 30,
Gate A actual-Hermes HTTPS 26, Gate B units 62 and the then-current 16 new unit
tests: **238 tests in completed suites**. All **126 browser/renderer checks**
passed in that same attempt, including refresh, restart and negative leakage.
Model-input and learner-output isolation checks passed in those completed stages.

The Gate B runtime suite then exceeded its unchanged **600-second aggregate
deadline** after **34 of 57** methods completed successfully. It was executing
`test_validation_json_in_prose`. No assertion failure was reported in that
attempt. `subprocess.TimeoutExpired` was followed by cleanup
`PermissionError [WinError 32]` for a synthetic temporary `core.db` still held
by a worker after the suite parent was killed. Surface integration had taken
477.603 seconds and Gate A runtime 527.618 seconds; earlier runs of these suites
took 198.063 and 230.630 seconds. This demonstrates substantially slower execution,
but does not establish the underlying host-resource cause. No per-request,
worker, provider or aggregate certification deadline was extended.

The second-/third-grant stages and final fingerprint check were not reached.
Therefore **full offline certification did not pass**. All existing 413 test
methods are retained; this report does not claim they all passed a fresh complete
run. An earlier attempt in this task completed the 57 Gate B runtime methods,
but its later obsolete reservation assertion failed, so it cannot authorize the
current application either.

Follow-up testing passed **150 unit tests**, including **17 new selector and
diagnostic tests**, with zero failures/errors. Six focused actual-Hermes/HTTPS
mock integration methods passed: canonical selection, genuine stale-state harness
rejection, strict valid response, literal/encoded-notes rejection, unauthorized
ID/replay rejection, and exact actual-wire timeout reservation with historical
hold preservation. These are focused results, not substitutes for certification.

The new offline runner now records fixed infrastructure failure categories even
when cleanup masks a suite timeout, and checks historical hashes on failure.
This diagnostic-only follow-up is unit-tested; it is not claimed to have passed
the full integration chain. The separate final JSON is explicitly a review of
observed terminal results and read-only integrity evidence, not a successful
certificate or a launcher permit. Final application digest:
`316ad8e8bad3448c8814a9401f821771880776eb3da280a8c7c4a4f70815fb00`.

Final read-only review confirmed all three production databases and all three
historical smoke reports remain byte-identical to the evidence snapshot.
All three grants remain consumed; the original USD 0.044070 hold, second settled
USD 0.006378 and third settled USD 0.006543 remain unchanged. No Python/Edge
process remained visible in the post-failure process check. No temporary cleanup
or historical-state reset was performed to conceal the failure.

Resolve the Windows/browser startup and execution-time reliability blocker, then
rerun the dedicated offline script with the seven documented runtime arguments.
Do not increase limits, suppress checks, infer success from the earlier results,
or issue another real smoke grant. Continue fixture-driven selector and policy
development offline. Live study, fourth authorization and real provider calls
remain disabled/forbidden.
