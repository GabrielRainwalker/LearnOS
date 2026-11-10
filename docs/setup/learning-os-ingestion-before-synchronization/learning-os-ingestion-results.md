# Milestone 5 — complete offline certification

Final result: **PASS**. 588 Python tests; 568 browser/renderer checks; 72 independently validated stages. Zero failures, errors, skips, stage timeouts, cleanup errors or remaining child processes.

Preserved baseline: all 533 Python tests and all 410 browser/renderer checks. Added: 55 Python tests and 158 browser checks. No previous mandatory test file was edited.

Actual installed Hermes AIAgent and tool dispatch were exercised through the existing request gate and forwarding implementation with local HTTPS mocks. No real provider request, real profile access, live study activation or fourth grant occurred.

## Executed suites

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
| test_ingestion_storage | 5 | 0 | 0 | 0 |
| test_ingestion | 28 | 0 | 0 | 0 |
| test_ingestion_activation | 6 | 0 | 0 | 0 |
| surface_runtime_checks | 21 | 0 | 0 | 0 |
| live_runtime_checks | 26 | 0 | 0 | 0 |
| smoke_runtime_checks | 57 | 0 | 0 | 0 |
| second_runtime_checks | 19 | 0 | 0 | 0 |
| third_runtime_checks | 59 | 0 | 0 | 0 |
| session_runtime_checks | 12 | 0 | 0 | 0 |
| session_browser_checks | 17 | 0 | 0 | 0 |
| ingestion_runtime_checks | 8 | 0 | 0 | 0 |
| ingestion_browser_checks | 8 | 0 | 0 | 0 |
| original | 46 | 0 | 0 | 0 |

## Browser and isolation

Original browser/renderer: 126 checks. Existing complete-session browser: 284 checks. New ingestion/arithmetic browser: 158 checks. Both model-input and learner-output isolation passed independently. Source server revocation and owned browser destruction passed.

New browser scenarios A-H all completed: statement-only review without answer exposure; private page/solution review and revocation; H1-assisted correction through actual Hermes; success after prior answer exposure without independent credit; draft/refresh/restart/incomplete identity; invalid ID; unsupported work; provider failure with no automatic restart dispatch.

Unit/integration acceptance also passed for exact page/span provenance, immutable reviewed translation, hash-bound approval, duplicate import, changed-document pending identity, encrypted/active/empty or malformed PDFs, missing/revoked evidence, strict integers/operands, forged fields and instruction IDs, migration rollback, prior learner row preservation, source-free serialized requests and scoped shared journal ownership.

## Corrective changes found during implementation

- The shared surface journal previously reused pending IDs and receipts across exercises. A transactional owner map now scopes operations, recovery and receipts without changing legacy request IDs.
- Approval could survive a crash before review-context destruction. A separate persisted closure marker now blocks startup until a real private closure proof has been committed; uncertainty is never assumed safe.
- A runtime constructor opened SQLite before validating the installed sanitizer. If validation raised PermissionError, that connection could lock temporary resources. Validation now precedes ledger creation; regression coverage passed. Eight obsolete directories from the initial failed development run were removed after certification; no learner or historical journal was involved.

## Source and approval

Only the selected page was processed into a private database; no purchased English text, PDF or rendered source image was exported into Git. The separate provenance JSON contains hashes and locators only. The original PDF remains unchanged.
Production human approval remains pending manual acceptance. Automated review/approval records existed only in disposable test databases and do not approve the real learner package.

## Fingerprints and historical integrity

Hermes commit: `eb8d21f482142c236550762ebdb5df4004c39696`.
Application SHA-256: `93c8e5ccff0ff80ff0f3d575a73e81614e78465ea343b094f0462553cd305c05`.
Source SHA-256: `ebaeb55187479a268fe8c5172f639fd5ebbcb6377137f5a4327af4a746b7b5ed`.
All common runtime/dependency/skill/source fingerprints match the Milestone 4 evidence. The intentionally changed application has a new fingerprint; PDF configuration/toolchain fingerprints are additional. All 72 stages share the same snapshot and final content fingerprints match.
All three historical dispatch journals, three historical smoke reports and previous certification evidence remain byte-for-byte unchanged. The unresolved original hold and settled records were neither reconciled nor modified.

## Launch and limits

`& ".\scripts\start-learning-os-arithmetic.ps1" -EnableOfflineSession` reruns fresh certification and opens the owned offline interface only on success. Omitting the flag certifies without opening a study session. Default state reuses the ignored Milestone 4 directory and the same SQLite files.
The JSON report is diagnostic, never activation authority. No real-provider mode is permitted. The human manual acceptance procedure and limitations are in learning-os-ingestion.md.
Only this exercise, exact integer addition and one H1 are supported. A crash after approval but before verified review closure fails closed and needs offline operator investigation. The pinned native PDF tools are not an exploit-resistant OS sandbox for arbitrary malicious PDFs. Numeric success is not conceptual mastery or full Learning_OS V1 acceptance.
