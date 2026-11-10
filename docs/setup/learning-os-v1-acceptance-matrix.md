# V1 requirement-to-evidence audit

Current status: exhaustive run `17db06b747724b18826fcdfc78a4f9ef` passed all
150 stages (1,189 Python tests, 2,056 browser/renderer checks) with matching final
fingerprints and no failures, errors, skips, timeouts or cleanup errors. The same
supervisor issued release `7728765d87444bb0a34f694a6a7808c5`. Supplementary run
`32b04375479d406390f366e31bb84c2b` passed 43 real-seal checks across two ordinary
openings without development certification. All mandatory evidence named below
executed in that full run; human/source approvals remain distinct requirements.
See [the final release report](learning-os-v1-offline-release.md). This matrix
itself is never release authority, and `full_v1_acceptance` remains false.

| Owner requirement | Implementing authority | Relevant mandatory evidence | Remaining acceptance |
|---|---|---|---|
| Ordinary Windows opening/resume without development tests | `Learning_OS.vbs`, `app/desktop.py`, `profiles.py`, `release.py`, `release_seal.py`, `permit.py` | `test_app_desktop`, `test_app_widgets`, `test_app_tasks`, `test_app_profiles`, `test_app_release`, `test_release_seal` | Fresh release and actual-seal UAT passed; human double-click acceptance remains |
| Approved subject/goal/material/activity selection | `app/workspace.py`, `surface/workspace_ui.cjs`, `catalog_session.py` | `workspace_browser_checks`, `catalog_browser_checks`, `test_workspace` | Exhaustive run passed; human selection UAT remains |
| Exact source recommendations and separate source/synthesis | `ingestion/source_pages.py`, `grounding.py`, `harness/grounding.py`, `surface/grounding_review.py` | `grounding_browser_checks`, `library_intake_browser_checks`, `test_reviewed_grounding`, `test_grounding` | Human source/translation/lineage review; no automatic source truth |
| Practice-first without mandatory source delivery | Existing catalog entry modes and source-delivery gate | `WorkspaceBrowserTests.test_practice_entry_revokes_source_and_uses_actual_hermes_h1` | Exhaustive run passed, including separate server revocation and owned destruction |
| Supported deterministic mathematics/physics | Existing legacy verifiers and `domains/extended_packs.py` | `test_extended_packs`, `library_runtime_checks`, `library_browser_checks` | Bounded exact addition/constant-speed tasks only; no general or conceptual verification |
| Practical programming workflow | Trusted fixed trace pack, typed prediction form | `test_programming_boundary`, `test_extended_packs`, actual trace H1/browser cases | Trace prediction only; learner-code execution remains unavailable |
| Canonical targeted intervention through actual Hermes | Existing `worker.py`, plugin authorization, independent request gate, selector and handler | Original eight installed-runtime cases; `surface_runtime_checks`, `library_runtime_checks`, `controlled_runtime_checks`, `test_instruction_selection` | Pinned actual loop and mock transport; no claim of new live-model success |
| Persist attempts, drafts, assistance and exposure | One existing harness/SQLite store, catalog and request journals | `test_session_surface`, `test_synchronization`, `catalog_browser_checks`, `review_browser_checks`, migration/rollback suites | Exhaustive run and ordinary-profile restart UAT passed; no real DB migration |
| Independent evidence, missing requirements and explicit reviews | `harness/reviews.py`, `surface/review_session.py`, same original slot authority | `test_review_lifecycle`, `test_review_surface`, `review_browser_checks`, `test_trusted_retry` | One eligible attempt per slot; explicit dates only after declared independent proofs; no automatic interval |
| Reviewed extensible local library | Selected-page extraction, immutable approval/version/source bindings, derived layer | `test_source_pages`, `test_source_library`, `test_library_review`, `test_derived_practice`, intake/derived browser cases | Actual new proprietary material requires the human's own review; no bulk ingestion or invented reference |
| Model-input isolation | Full allowlisted request projection and serialized SDK request admission | Gate/skill/auxiliary-path tests, `surface_runtime_checks`, forwarding/contract suites | Independent current execution passed; sources, gold, private verifier/mastery data excluded |
| Learner-output/source-closed isolation | Canonical persisted output, owned Edge, revocation, capability and request-context binding | Original browser partitions, review/history, stale-capability and negative source tests, renderer aggregates | Independent current execution passed; no source/history restoration or formula scaffolding before authorized hints |
| Accounting/history and zero paid activity | Existing one-use financial gates and immutable historical files | All Gate A/B, second/third-grant, M7/risk/controlled suites; final protected-file verification | No real calls, grants, credential access, reconciliation or financial changes authorized |
| Integrity and fail-closed release | Exhaustive certifier, immutable run mechanism, installed-code/resources fingerprints, actual DPAPI seal | `test_app_certification`, `test_app_browser_integrity`, `test_run_evidence`, `test_offline_stages`, all 150 stages | All 150 stages passed with matching final bytes and cleanup; no authority from copied JSON |
| Human product acceptance | Manual Windows/browser UAT | `learning-os-v1-manual-acceptance.md`; supplementary automated actual-seal probe | External human decision remains unrecorded; `full_v1_acceptance` stays false |

The supported scopes are disclosed in the UI and manual instructions. A numerical
or trace result is not conceptual understanding, source support is not world
truth, a distinct opening is not a validated retention interval, and tracked
independence cannot detect outside assistance. Completed sessions and all their
evidence remain immutable; a renamed corrected problem is never novel evidence.

No existing ADR was edited. The expanded owner goal supersedes the old narrow
V1 subject/scheduling scope while preserving the one-harness/runtime architecture,
assistance rules, slot authority and disabled learner-code execution. Actual paid
testing, real-state migration and human source/UAT approval are separate gates.
