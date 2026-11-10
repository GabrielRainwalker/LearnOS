# Offline Windows application development checkpoint

Status: offline release issued and ready for human acceptance after the complete
2026-10-27 certification and actual-seal UAT. The intermediate development
checkpoints below remain historical. See the final checkpoint at the end and
[delivery report](learning-os-v1-offline-release.md). Full human/live acceptance
remains unapproved; a focused report alone is still insufficient authority.

## Reused execution boundary

The application uses the existing CatalogSession, SQLite Harness, BrowserOwner,
OwnedMockForwardingRuntime, installed pinned Hermes AIAgent, independent request
gate and local HTTPS mock. It has no real transport option or credential loader.
Legacy domain package/verifier bytes remain unchanged. Source revocation and
verified destruction of the complete owned Edge context are independent gates.

The workspace provides approved goal/material/activity filters, exact approved
reading locators, practice-first entry and public progress. It never adds source,
progress summaries or mastery records to model context. Practice mode refuses
source GETs server-side and does not reset prior-answer exposure or assistance.

The active view is reconciled inside the existing progress response. It does not
perform competing background workspace GETs after enabling mutating controls.
Catalog startup waits for its initial read; failures have explicit read-only
recovery. There are no automatic POST retries.

## Ordinary release integrity

`learning_os/app/release_seal.py` protects offline metadata with current-user
Windows DPAPI, application payload integrity and complete-envelope checksums.
It binds the installation root and exact fingerprints. It is not hardware
attestation or protection against arbitrary malicious modification by the trusted
local account owner. Windows documents normal same-user/computer behavior and
roaming exceptions; this must not be presented as universal machine binding.
See [CryptProtectData](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata)
and [CryptUnprotectData](https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptunprotectdata).

`release.py` issues release metadata only from the fresh in-process application
certificate. Normal startup verifies the seal, immutable evidence inventory and
current bytes without executing certification suites. Unauthenticated acceptance
JSON cannot select runtime paths to read/hash. Candidate verification precedes
publication; failed issuance cannot replace the previous pointer. Metadata alone
does not create runtime authority.

Fixed forbidden capabilities: real provider, provider credentials, live grants,
learner code execution and real-state migration. Release authority is a distinct
type and cannot be used as a controlled live certificate.

The fingerprint inventory includes the Windows launcher, pythonw, relevant Tcl
runtime, core Python DLLs and existing application/Hermes/dependency/source hashes.
Ordinary startup still reads relevant bytes. Its cold-start latency and responsive
desktop progress/cancellation require further acceptance work; do not claim
instant startup or substitute metadata timestamps for content verification.

## New profiles only

`profiles.py` creates a separate GUID profile after explicit desktop confirmation.
It never adopts unmarked legacy state, discovers provider profiles or migrates an
existing learner database. Initialization leaves a `creating` marker on failure;
it does not automatically repair, delete or reset that evidence. Only successful
initialization publishes `ready`. SQLite handles close before cleanup.

Optional Kiselev setup uses the existing private, hash-bound human review before
the fresh database reaches v4. Statement, original answer page and worked solution
exposure remain distinct. Actual answer display is recorded before delivery.
Approval is not performed by the model or inherited from another profile.

## Implemented, inactive extensions

`domains/extended_packs.py` contains bounded integer addition, constant-speed
distance verification and prediction of a fixed trusted Python trace. It contains
no interpreter or learner-code executor. Partial traces are incomplete work,
not diagnosed errors. These packages are **not registered or selectable**.
Source approval, general catalog/storage integration, browser forms and actual
Hermes isolation verification are still required before activation.

No conceptual understanding, program execution or fluency follows from an exact
numerical/trace result. Existing mastery/scheduling gates remain mandatory.

## Executed focused checkpoint

Run: `learning-os-v1-focused-runs/604c5c53591848babd54ee7d5fabb999/`.

- 262 Python tests, including the original 46 offline regressions.
- 140 browser checks through actual Edge; actual Hermes/local HTTPS H1 exercised.
- 17 stages; zero failures, errors, skips, timeouts or cleanup errors.
- Initial/final fingerprints match; historical journal bytes unchanged.
- Zero real Kimi calls, real profile access, real-state migration or live grants.
- `all_prior_mandatory_tests_executed=false`: this deliberately focused selection
  is not the full mandatory suite and cannot issue a release.

Earlier failed focused browser reports remain diagnostic evidence. The final
workspace probes additionally cover restart, drafts, source denial, no competing
workspace request, unchanged assistance/exposure and read-only failure recovery.

## Developer build and eventual manual startup

The full builder is implemented but has not been executed for this checkpoint:

```powershell
powershell -NoProfile -File .\scripts\certify-learning-os-app.ps1 -BuildOfflineRelease
```

It must execute all prior mandatory stages and all applicable new tests in one
consistent snapshot. Incomplete, failed, stale or mismatched evidence denies
release issuance. No real profile or paid call is part of this command.

After an exhaustive release succeeds, the intended normal entry is double-click
`Learning_OS.vbs`. Choose/create an isolated offline profile, optionally perform
the existing private source review, then select a goal/material/activity. Start
by reading or practice, verify closure, save drafts explicitly, submit, continue,
pause/resume and inspect the deterministic summary. Manual acceptance remains
outstanding; no current instruction authorizes real-provider study.

## Remaining V1 work

See `../plans/learning-os-v1-delivery.md`. Reviewed selected-page intake and bounded
domain integration are now implemented and undergoing aggregate verification.
Grounded evidence relationships and the conservative review workflow are now
implemented with focused actual-browser/Hermes evidence. Full current-snapshot
release certification, positive sealed ordinary startup and human UAT remain
incomplete. Unsupported capabilities stay visibly unavailable. Existing focused
evidence never authorizes new code.

## Reviewed source library (development; activation unavailable)

New application profiles explicitly choose schema v5; existing v4 profiles are
never migrated by opening them. The native profile chooser's "Adicionar material
local" action accepts one selected page from an explicitly chosen trusted PDF.
Processing remains local in the existing bounded extraction job. This is not a
sandbox for hostile PDFs and does not offer OCR or bulk ingestion.

The original page is shown only in an owned disposable Edge context. Before
delivery, an append-only pre-package page-access record conservatively records
possible answer exposure. Exact Unicode spans, original extraction/page hashes,
separate versioned translation and bounded trusted verifier parameters form an
immutable pending package. Unsupported domains/code are rejected. A separate
owned review window shows the original statement, translation, source offsets,
parameters and verifier scope/hash, with no solution by default. Deliberate
private-page/solution access is also recorded before delivery.

Human approval does not establish source closure. Source revocation and verified
destruction of the complete review context must both precede session activation.
Private owner identities use the existing surface journal and Windows process
identity checks. An alive or uncertain prior context fails closed on restart.
Approval/replay never resets assistance, exposure or learner state.

Because an owner importing a page has seen an unclassified page, new activities
on that page conservatively retain answer exposure. A renamed concrete problem
cannot erase that history. No independent credit is claimed for its correction.
Source review is not assumed to be performed by a different learner. External
assistance outside application-owned contexts cannot be measured.

Supported extensions are exact bounded addition (2–6 operands), integer SI
constant-speed distance and arithmetic prediction of a fixed trusted Python
trace template. No learner code runs. Numeric/trace success is not conceptual
understanding, fluency or automatically scheduled review. All existing Ponder
and Kiselev verifiers and policies remain unchanged.

Fresh focused aggregate evidence (not release authority):
`learning-os-v1-focused-runs/78a13996a68144e28cf55d65fdebf55d/` contains 329 Python
tests, 327 browser/renderer checks and 26 completed stages, including original
regressions and actual Hermes/HTTPS/Edge integration. Zero failures, errors,
skips, timeouts or cleanup errors; matching initial/final fingerprints and
unchanged historical journals. Its verified report SHA-256 is
`5532bf790f1749b761ca4049640f7d4e3e7eb2eef1b948fe9a678cfe5088257d`.
The exact code/test/script manifest is in
`learning-os-v1-review/78a13996a68144e28cf55d65fdebf55d/implementation-manifest.json`.
The full previous mandatory inventory was deliberately not claimed by this
focused checkpoint. No offline release has been issued.

Changes after that immutable snapshot have focused evidence only: all selected
public reading spans appear in the private human review; admission hashing and
selected-page extraction have cancellable progress; source views distinguish
verbatim from registered synthesis and recomputed support. Source closure hides
both layers. `learning-os-v1-source-intake-all-readings.json` records 2 actual
Edge scenarios/56 checks, and `learning-os-v1-grounding-browser-focused.json`
records an actual Edge/Hermes/local HTTPS assisted-trace scenario/43 checks.
These reports are diagnostic, not release authority or full certification.

The grounding checker is intentionally limited to bounded polynomial equations
with exact rational coefficients. It runs no Python/eval, cannot infer notation
mappings, does not check physical meaning/units, and leaves functions, radicals,
symbolic division and other unsupported forms unverified. It neither establishes
source truth nor learner competence. Existing records lack explicit reviewed
pairwise lineage, so document names or a stored common label cannot manufacture
independence. At that historical checkpoint cross-source annotation/review
persistence was unfinished; its subsequent implementation and scoped limitations
are recorded in the active delivery checklist and evidence-development document.
## Final offline release checkpoint — 2026-10-27

The development checkpoints above are retained as history. The final fresh run
`17db06b747724b18826fcdfc78a4f9ef` passed 1,189 Python tests, 2,056 browser/renderer
checks and all 150 stages with matching fingerprints and zero failures, errors,
skips, timeouts or cleanup errors. Its same supervisor issued the offline seal;
two actual-seal ordinary openings subsequently passed 43 supplementary checks
without invoking development certification. See
[final delivery and human UAT](learning-os-v1-offline-release.md).
Human full-V1 acceptance and live-provider activation remain unapproved.

