# One complete offline Ponder session

This milestone is an offline, single-item regression session. It uses the pinned
Hermes `AIAgent` at `eb8d21f482142c236550762ebdb5df4004c39696`, the existing
Learning_OS harness and databases, canonical instruction-ID selection, and the
existing credential-isolated forwarding implementation against a local HTTPS
mock. It never enables a real provider. No smoke launcher or grant is involved.

## Start and resume

Run from the repository in PowerShell. Omitting `-EnableOfflineSession` performs
certification only. Including it runs the same fresh certification and opens a
dedicated Edge window only if every mandatory stage passes. A saved report is
diagnostic evidence and cannot authorize startup. Keep the PowerShell process
open; closing the dedicated window or pressing Ctrl+C preserves committed work
and releases owned processes and database handles.

```powershell
.\scripts\start-learning-os-session.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' `
  -EnableOfflineSession
```

The default `.learning-os-offline-state` directory resumes the existing offline
exercise, including an existing attempt and assistance history. It does not
reset progress. Existing sessions without recorded reading provenance are
explicitly labeled as such; their phase and attempts are preserved. To inspect
the complete reading-to-attempt workflow without changing existing learner
state, use `-StateDirectory "$env:TEMP\LearningOS-M4-UAT"` with an initially
empty, dedicated directory. Do not delete or reset a session to gain independent
credit for a corrected item. Separate disposable directories are only for
regression acceptance scenarios.

## Boundaries

The reading package contains only the two approved formula spans in
`p_pdf_plan/ponder_test.txt`, bound to the original file hash and exact Unicode
character locators. The original file remains unchanged. The package identifies
itself as single-source regression evidence, with unknown lineage, and never
claims course authority or verified equivalence. Source, verbatim evidence,
normalized claim and claim/evidence links remain distinct records. No PDF
extraction, additional teaching content or new domain package is introduced.

Starting an independent attempt first commits source-access revocation in the
harness. Source responses hold the session lock through emission. The supervisor
then closes the complete launcher-owned Edge context, including popups, verifies
normal closure acknowledgement, process exit, Job descendants, released handles
and removal of temporary browser resources. Only then can the private closure
proof start an attempt. Source revocation alone cannot do so. Missing or uncertain
acknowledgement, process termination or cleanup failure withholds the attempt.

A fresh Edge context and rotated server capabilities follow closure. Old URLs,
old capabilities, browser history and cached source-bearing contexts cannot
restore source access. Both the session capability and an owner-only HTTP header
are required for API routes. Opening the printed URL in an ordinary browser does
not authorize source access. Reading cannot reopen after an attempt starts.

Closed model requests contain only the existing operational projection, public
target/state and learner production, plus state-authorized canonical instruction
choices. They contain neither the reading package nor verifier answers,
tolerances, internal records or mastery slots. The independent serialized request
gate, existing worker network guards and existing tool authorization remain in
force. Hermes prose, reasoning, progress, raw tool data and exceptions remain
private. The browser renders only canonical accepted instructions, escaped own
work, public parameters and deterministic status/summary fields.

Schema version 1 migrates transactionally to version 2 in the existing core
SQLite file. Version 2 adds source provenance, session closure and drafts; no
second pedagogical database or state machine exists. Old attempt IDs,
assistance, submissions and slots survive migration. The existing surface
journal remains the operation/idempotency and mock-accounting journal. Restart
recovers committed operations without rerunning interrupted model requests.

## Manual acceptance

The unchanged regression input is in
[ponder_bragg_2theta.json](../../tests/learning_os/fixtures/ponder_bragg_2theta.json).
For the formula/work field, its initial production is
`d = a/sqrt(h^2+k^2+l^2); n lambda = 2d sin(theta)`.

1. In a fresh disposable session, check the public copper/cubic parameters,
   objective, two exact formula excerpts, provenance label and locators. The
   attempt form is unavailable during reading.
2. Press **Fechar fonte e tentar**. The old dedicated window must disappear and
   a fresh window must open at `ClosedAttempt · none`, with no source. Back,
   refresh and an old URL must not retrieve the reading. If closure fails, no
   independent attempt is created.
3. Enter a partial production and press **Salvar rascunho**. F5 must restore the
   draft without creating a submission. Edit it without saving: the UI must say
   the changes are unsaved. Only explicit saving persists a draft.
4. Submit incomplete work. F5 must restore incomplete feedback and the same
   attempt. Stop/relaunch with the same state directory: saved draft, captured
   production and attempt identity must survive.
5. For the assisted regression, use the canonical fixture's formulas/work and
   values `dhkl_nm = 0,2087`, `theta_deg = 21,68`, `two_theta_deg = 41,361`.
   The local synthetic tutor selects the existing H2 instruction. Press
   **Continuar** to open the assisted retry, then submit the fixture correction
   (`two_theta_deg = 43,361`, keeping the other quantities). Assistance must
   remain H2. Finish: the summary must say **Correção assistida**, with no
   independent mastery credit and no invented review date.
6. In a separate disposable independent-success regression, submit the complete
   formulas/work and numerically correct fixture values on the initial closed
   attempt. Finish: **Sucesso numérico independente** records only the existing
   closed-production evidence. It must still state that conceptual understanding
   was not evaluated, mastery is unmet and review scheduling is unavailable.
7. Test an unsupported gap by changing `dhkl_nm` to `0,9`. The application must
   stop tutoring that gap without an angle hint or model call. Finish records
   **Lacuna sem intervenção suportada**.
8. Optional disposable negative cases: launch with `-MockScenario invalid-id` or
   `-MockScenario provider-failure`, then submit the incorrect fixture. The
   operation must be withheld with captured work intact and no raw provider
   output. There is no automatic retry. Every launch still requires full fresh
   certification for that configuration.
9. Finish and relaunch the same directory. The evidence summary must be stable,
   and the closed session must not silently create a fresh independent attempt.

The complete numerical fixture is a regression aid, not assessment evidence of
the human tester's understanding. The interface never supplies those reference
values. Independent success, assisted correction, incomplete work, unsupported
gaps and unmet mastery requirements are separate outcomes.

## Certification and limits

The fixed diagnostic destination is
`docs/setup/learning-os-session-results.json`; per-stage results are under
`docs/setup/learning-os-session-stage-results/`. Every old mandatory Python test,
actual-Hermes/mock test and original 126 browser/renderer checks still runs, plus
the new source/migration, lifecycle, launcher, actual-runtime and owned-browser
scenarios. Stages execute sequentially under the existing 600-second cap.
Missing stages, failures, skips, unfinished processes, cleanup errors or changed
application/dependency/Hermes/source fingerprints reject certification. The
prior certificate/stage files and historical financial records are hashed
before and after, without updating them.

Certification includes a short headed Edge check; it may briefly display a test
window. Full certification and dependency fingerprinting take time. Per-turn
fingerprinting is retained; wait for **Processando** rather than resubmitting.

Only one Ponder item is supported. The available canonical intervention applies
to the existing theta/two-theta execution gap; other diagnosed gaps and repeated
failed corrections stop safely. No new mastery rules, novel-item evidence,
conceptual assessment, review dates or multi-session curriculum are invented.
Unsaved drafts can be lost when a window closes. External assistance, copied
source outside the owned browser, arbitrary trusted-application modification
and OS-level compromise remain outside this local isolation boundary. This is
neither live-provider certification nor full Learning_OS V1 acceptance.

## Executed certification

Fresh PowerShell certification completed with process exit code 0. All 65 stages ran sequentially on the same snapshot. No stage timed out; every owned process tree drained and every scratch directory was removed. The longest stage took 62.375 seconds; the existing 600-second stage limit was unchanged.

533 Python tests passed (all previous 443 plus 90 new). Browser/renderer checks: 126 original plus 284 new = 410. All failures, errors and skips were zero.

| Suite | Tests | Failures | Errors | Skips |
|---|---:|---:|---:|---:|
| test_authorization | 4 | 0 | 0 | 0 |
| test_surface | 24 | 0 | 0 | 0 |
| test_surface_activation | 4 | 0 | 0 | 0 |
| test_browser_runner | 5 | 0 | 0 | 0 |
| test_live_usage | 18 | 0 | 0 | 0 |
| test_live_transport | 12 | 0 | 0 | 0 |
| test_smoke | 28 | 0 | 0 | 0 |
| test_response_validation | 34 | 0 | 0 | 0 |
| test_second_smoke | 35 | 0 | 0 | 0 |
| test_third_smoke | 23 | 0 | 0 | 0 |
| test_instruction_selection | 17 | 0 | 0 | 0 |
| test_offline_stages | 11 | 0 | 0 | 0 |
| test_session_sources | 13 | 0 | 0 | 0 |
| test_complete_session | 23 | 0 | 0 | 0 |
| test_session_surface | 13 | 0 | 0 | 0 |
| test_session_launcher | 12 | 0 | 0 | 0 |
| surface_runtime_checks | 21 | 0 | 0 | 0 |
| live_runtime_checks | 26 | 0 | 0 | 0 |
| smoke_runtime_checks | 57 | 0 | 0 | 0 |
| second_runtime_checks | 19 | 0 | 0 | 0 |
| third_runtime_checks | 59 | 0 | 0 | 0 |
| session_runtime_checks | 12 | 0 | 0 | 0 |
| session_browser_checks | 17 | 0 | 0 | 0 |
| original | 46 | 0 | 0 | 0 |

All browser acceptance scenarios A-J passed, as did headed Edge, the production broker, uncertain acknowledgement, terminated owner, missing evidence, unsupported gaps and reading-only completion/restart (K-Q). Model-input isolation and learner-output isolation passed independently. Server-side source revocation and owned-browser destruction both passed.

Pinned Hermes commit: `eb8d21f482142c236550762ebdb5df4004c39696`. Application SHA-256: `8139626d10b9b6696a7810fdc2dfe02edf262bc2e0d69ae89c7f4a6a6a577eed`. Full fingerprints are in the diagnostic report. All 56 prior certificate/source evidence hashes and historical financial journal/report hashes matched before and after. The learner state and real-provider journals were not migrated or altered by certification.

Offline activation is permitted only through a new successful certification in the same supervisor. No learner session was started by this certification-only execution. Live-provider activation remains disabled; real Kimi calls and real profile access were zero; fourth-grant permission remains false.

Exact added/changed files and their content hashes are in [learning-os-session-files.json](learning-os-session-files.json). The two `*-development.json` files retain development failures/rejected-snapshot diagnostics; they are not activation certificates. No prior certificate was overwritten.
