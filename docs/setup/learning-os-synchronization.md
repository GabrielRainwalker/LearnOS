# Milestone 5 UAT — recovery of completed browser operations

Offline-only correction, 2026-10-19. No live smoke, provider request, credential
access, learner-state reset, financial-journal change or pedagogical-policy change.

## Demonstrated cause and retrospective limits

The original complete-session UI kept `busy=true` while awaiting an unbounded
POST fetch and then an unbounded progress fetch. It had no operation-status
probe, delivery deadline or autonomous recovery. If either delivery remained
unresolved, its `finally` block never ran, even after the harness committed the
canonical instruction. F5 constructed another client and read the persisted
state, which explains recovery without a new attempt.

The pre-fix reproduction used owned Edge, the installed Hermes AIAgent and the
existing forwarding implementation against a local HTTPS mock. Playwright held
delivery after the real server response; it did not replace the agent or harness.
One mock request completed, phase was persisted as `Intervene`, hint `H1`, and
the relevant journal row was `done`, while the browser still displayed
`Processando.` with disabled controls. The regression failed with the fixed
check name `committed_response_ui_still_processing`. The failed driver's exit
also caused a secondary orderly-close protocol error; neither is a passing run.
See `learning-os-sync-reproduction.json`.

The supplied terminal output separately demonstrates Windows socket error 10053
while writing POST and progress responses. A broad handler then attempted a
second response on the same disconnected socket, producing a second traceback.
It did not roll back a committed harness operation. Historical logs lack browser
network timing and cannot prove what originally caused the socket abort; F5
itself can abort an outstanding request. We do not infer an exact network or
antivirus cause from that error.

Read-only inspection of the existing arithmetic learner database confirmed an
initial incorrect attempt and its H1 retry, still incomplete when the session
was finished. The scoped surface journal contains start, draft, incomplete
submission, accepted H1 submission, accepted Continue and accepted Finish; there
is no later attempt submission after Continue. Thus the saved `Trabalho
incompleto` summary is consistent with an unsubmitted retry, not a new
classification invented by refresh. Identity digests preserve the parent link
without publishing learner work. Core database/sidecar hashes and the surface
journal hash matched before/after inspection. Only public state and delivery
metadata were queried, not source text, verifier data, mastery records or usage
tables. See `learning-os-sync-existing-state.json` and
`learning-os-sync-existing-journal.json`.

Full dependency/source fingerprint verification precedes every mock generation
and runs under the session operation lock. A standalone measurement took
40.594 seconds (`learning-os-sync-fingerprint-timing.json`). This is legitimate
pending work, separate from lost response delivery. The verification and all
worker, provider, accounting and production security deadlines are unchanged.

## Narrow correction

- `session_ui.cjs`: five-second browser delivery deadlines; on uncertain POST
  delivery, poll only its existing journal identity; then reconstruct the UI from
  authoritative progress. Initial/F5 progress reads also recover automatically.
  Actions remain disabled until a complete authorized state read succeeds.
  No POST, model call or phase transition is automatically repeated or predicted.
  Fixed synchronization/refusal feedback replaces unsafe exception reflection.
- `session.py`: authenticated delivery probes read only `issued`, `pending` or
  `done`, scoped to the current session. A separate read-only SQLite connection
  avoids waiting for the generation lock and is explicitly closed. The endpoint
  creates no IDs, attempts, receipts, mastery evidence or accounting entries.
- `server.py`: expose that status route under both existing browser capabilities;
  catch only connection/timeout delivery failures and never write a second reply.
  Other implementation errors are not suppressed by the reply helper.
- `offline_stages.py`: retain the exact previous test inventory/partitions and
  add mandatory unit and browser stages. New delivery/restart scenarios run in
  independent process trees; final aggregation rejects missing or failed stages.

The deterministic harness, schema, canonical text, verifier, source closure,
H0–H4 rules, assistance history, exposure tracking and mastery writers are unchanged.

## Regression coverage and development evidence

Thirteen unit regressions cover capability and identity checks, session scoping,
read-only behavior during a held generation lock, database failure, connection
closure/deletion on Windows, header/body disconnects, committed draft preservation
and propagation of unexpected write defects.

Eight owned-browser scenarios cover lost POST delivery, lost progress delivery,
Continue-to-retry delivery loss, delayed actual Hermes/mock completion, pending
F5, duplicate clicks, explicit idempotent replay, mock failure, unsupported repeat
errors, refresh/restart and incomplete retry identity, and explicit HTTP refusal.
The existing model-input/output and private-source checks remain mandatory.

The new recovery checks allow the existing 45-second worker envelope plus
delivery overhead (55 seconds from submission), and independently require UI
recovery within seven seconds after the intercepted response is available.
This replaces the new test's initially insufficient 20-second assumption, not a
production deadline. Some initial failures occurred while the worker was still
running, before any mock request had arrived. Relative post-commit timing prevents
a genuinely stuck client from passing through a larger startup allowance.

Development runs also encountered intermittent browser-opening failures
before any tutor call (their underlying Windows cause was not established), and
the deliberately overlong seven-second mock-header
delay exceeded Gate A's unchanged transport limit. The delay fixture was corrected
to one second, with a six-second pre-worker verification wait; the actual agent
loop and HTTP deadlines remain unchanged. Startup diagnostics are captured only
before model execution, with capability identities redacted. Failed development
reports do not certify or enable the interface.

The prior 588-test / 568-check certificate and its stage evidence were copied
byte-for-byte into `learning-os-ingestion-before-synchronization/` before running
fresh certification. Its archive manifest records every copied digest.

### Certification fixture race found by the first complete run

The first fresh aggregate stopped after 37 executed stages, at
`smoke_runtime_checks_05`. The unchanged process-termination test started a
15-second mock-arrival wait before Hermes cold startup. Telemetry shows a worker
lifetime of 24.875 seconds and a contained forwarder lifetime of 5.985 seconds.
Their 18.890-second difference includes startup and completion overhead; it is
not an exact forwarder-creation timestamp. The wait expired, the intended kill
did not run, and the forwarder exited normally with a mock header timeout
instead. This is a test orchestration failure, not a successful process-kill test
or evidence of a provider request. All transport was local/synthetic.

An actual-Hermes regression with a controlled 16-second pre-generation wait
reproduced the early failure. It also proved a secondary resource-lifetime defect
on this path: the fixed 25-second join expired while the submission thread still
ran, allowing teardown to close SQLite too early and produce Windows error 32.

The existing test now waits for an explicit forwarder-created event within the
existing worker budget, then starts its unchanged 15-second network-phase wait.
Its kill, exit-code, unresolved-reservation, consumed-authorization and no-replay
assertions are retained. No production deadline, test suite cap, network-phase
timeout, spending policy or acceptance assertion was enlarged or removed. The
new delayed-start regression then passed (35.297 seconds) through the real loop.
It is an additional mandatory integration stage. The failed aggregate and its
37 stage records remain in `learning-os-sync-certification-attempt-1/`; they
cannot authorize activation or be reused under the corrected fingerprint.

The next full execution passed all 57 Gate B tests and stopped at the same
pre-existing race duplicated in the second-grant termination fixture
(`second_runtime_checks_04`, 48 executed stages). Its 15-second wait also began
before forwarder creation; the observed result was a normal mock header timeout,
not the required process termination. That fixture now uses the same explicit
creation event and unchanged phase deadline. A separate delayed-start real-Hermes
regression covers its synthetic historical hold, consumed identity and no-rearm
checks. Evidence is preserved in `learning-os-sync-certification-attempt-2/`.
Neither failed aggregate constitutes certification.

The next execution was interrupted after 16 successful stages when the previous
interactive run ended. After resumption, another execution reached 60 successful
stages (through `third_runtime_checks_12`), then the tool host closed its stdout
and the supervisor was no longer running. Neither report contained a final
aggregate or an activation permit. Their evidence is retained in
`learning-os-sync-certification-attempt-4-interrupted/` and
`learning-os-sync-certification-attempt-5-host-interrupted/`. No stage failure is
inferred from these orchestration interruptions, and their partial results do
not authorize activation.

The complete launcher is rerun unchanged under a hidden independent Windows
process, with stdout, stderr and its exit code captured locally. This changes
only how the operator starts the offline checks; it does not change the
launcher, the in-memory activation permit, mandatory inventory, fingerprints,
stage deadlines, worker boundaries or acceptance checks. A detached child of
the interactive tool did not survive its cleanup; a harmless marker probe
verified the independent Windows parent before the final execution was started.

Both fixtures also distinguish worker creation from pre-worker verification.
They observe the real worker-created event before measuring the existing worker
budget for forwarder creation, then keep the original 15-second network wait.
This prevents verification latency from consuming the wrong phase allowance.
All process-kill and accounting assertions remain mandatory.

### Bounded refusal-body TCP reset

The third complete attempt passed 15 stages and failed one test in stage 16,
`test_session_surface`: the client received `ConnectionAbortedError` when sending
a forbidden JSON closure proof. The authenticated POST handler rejected nonempty
bodies for bodyless routes before reading them. On Windows, closing the HTTP
connection with unread TCP data can discard the already-written refusal.

A new fragmented-request regression reproduced WinError 10053 deterministically
without any agent or model. The handler now reads only an authenticated body
within the existing 16,000-byte bound and 10-second read timeout before refusing
its semantics. Oversize/unsupported framing still fails closed. Forged browser
proofs still receive HTTP 400 and never reach a harness operation. No body is
echoed, accepted as authorization or logged. The regression verifies five
fragmented refusals and unchanged `Input` state with zero attempts. The failed
aggregate remains in `learning-os-sync-certification-attempt-3/`.

## Pedagogical behavior and manual UAT

An incorrect supported initial sum permits the existing canonical H1. Continue
creates a retry with the same parent/assistance history. A further incorrect sum
after that H1 has no supported additional intervention and stops safely. It
does not generate another hint or independent mastery credit. Ending a newly
created but unsubmitted retry yields `Trabalho incompleto`; that is distinct
from an actually submitted incorrect unsupported retry.

Follow the updated synchronization UAT in `learning-os-ingestion.md`. The existing
command is unchanged:

```powershell
& ".\scripts\start-learning-os-arithmetic.ps1" -EnableOfflineSession
```

It must run fresh mandatory certification before opening the owned offline
interface. The JSON evidence alone cannot authorize startup. Omitting the flag
runs certification without opening a study session. When the original server
exits, rerun the launcher to resume; the browser never guesses a new server port
or replays uncertain work. Unsaved keystrokes remain outside persistence promises.

The final fresh certification outcome and exact manifests are recorded separately
in `learning-os-synchronization-results.md` and `learning-os-synchronization-files.json`.
