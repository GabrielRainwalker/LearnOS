# Execution recovery checkpoint

FROZEN SETUP DOCUMENT. The mutable operational checkpoint is now
`docs/plans/learning-os-v1-execution.md`. This setup file is itself a protected
input and must not be edited during certification. Run
`fe35d0cfb521464da33d4e0be0179469` has terminated: all 150 functional stages passed
but the aggregate failed because this file and the UAT probe were edited during
the run. No certificate or release was issued. The observations below are
historical, not current liveness or activation evidence.

Recovery update recorded 2026-10-27. This file is not evidence that a
process remains alive; inspect the actual handle/process and immutable artifacts
before resuming. Never restart because an observation expired.

- Active exhaustive run: `docs/setup/learning-os-v1-runs/fe35d0cfb521464da33d4e0be0179469/`.
- Unified execution session observed live: `4611` (TTY).
- Invocation: CorePython `-B -X utf8 -u docs/setup/learning-os-v1-review/certify-held-release.py`
  with the same explicit installed runtime/book/toolchain arguments as the normal certifier.
- Planned stages: 150; planned Python count including the original nested eight:
  1,187. Application-unit stage: 205 cases.
- Initial application fingerprint:
  `31bae3ea786846a6ef5fe3fb62265895930ddf068dc820502ae6480681bcd45a`.
- Installed Edge code/resources fingerprint:
  `e8c6d766c5a7b6a7dfa083b443b11241510f3f2113f036751390f5167a167dbf`.
- Pinned Hermes: `eb8d21f482142c236550762ebdb5df4004c39696`.
- Last verified live observation: session `4611`, `session_runtime_checks_02`
  started after the counter snapshot. Ninety-two completed stages passed at that
  snapshot: 827 Python cases including the
  original nested eight and 1,191 browser checks; zero failed stages/timeouts/
  cleanup issues. All new workspace/library/grounding/derived/review/browser
  flows passed, including the corrected independent physics prompt. The
  five surface-runtime, six Gate A forwarding, twelve Gate B, four second-grant
  and twelve third-grant runtime groups also passed. The remaining session,
  domain/catalog, M7/risk/controlled-provider and renderer inventory and
  final fingerprints are still pending. No release has been issued.
  Inspect actual outcomes and later artifacts; partial results are not authority.

Previous run `271e9875ccca46d6a0fe54332005284c` is terminal and intentionally
invalidated after 65 passing stages by the physics UI correction. Its helper
had displayed the distance formula before an authorized hint. Only that UI
phrase was removed; the target/verifier/H1/package bytes stayed unchanged.
The new browser assertion reproduced the old failure; corrected draft and
independent-success cases subsequently passed in focused actual Edge probes.
Actual Hermes physics H1 passed as well. See the delivery checklist for exact
diagnostics and the unrelated intermittent selection failure; do not relabel
that failed combined probe as complete success.

Code is frozen during the run. Documentation outside the fingerprinted application
roots may record facts, but do not alter code/tests/scripts/configuration/runtime.
The certifier attempts the remaining independent stages once after a clean failed
stage, but any failure denies the final report/seal. Cleanup uncertainty,
cancellation or fingerprint change stops immediately. No assertion, timeout,
pedagogical rule or prior mandatory case was removed or weakened.

The intermittent owned Edge close still has no proven internal cause. Forty
source-recovery cycles and a separate complete 17-case original browser diagnostic
passed. Earlier full attempts failed and remain preserved. Failure-only process
probes now retain sanitized roles for live owned PIDs, and direct test failures
retain coordinator diagnostics before cleanup. Do not claim the close problem
fixed merely because a later run passes. Distinct temporary Windows folders
address a separately reproduced launch refusal; source HTTP 403 recovery was a
separate deterministic UI bug and now has actual-browser regression coverage.

The supervisor deliberately HOLDS the actual fresh in-memory certificate after
all stages and final fingerprints pass. It prints `FRESH OFFLINE CERTIFICATE HELD`
and an exact `ISSUE_OFFLINE_RELEASE:<run_id>:<application_hash>` command. Inspect
the complete immutable report/current snapshot before sending that exact terminal
line to the SAME live session. No release is issued automatically. EOF discards
the certificate. Do not manufacture/reconstruct a receipt from report JSON if
the process/channel is lost; a new fresh execution would then be required.

If the exhaustive run succeeds and the same supervisor actually issues a sealed offline release,
execute the supplementary real-seal startup probe from this directory using
`runpy.run_path(..., run_name='__main__')` with the repository on sys.path and
Python `-B -X utf8`. It must not run before release success. The script is
`sealed-release-uat.py`: actual desktop/DPAPI/permit/harness/Edge/Hermes/HTTPS,
two disposable-profile openings, saved-draft/attempt identity, one synthetic H2
generation and deterministic correction without mastery. Only headless fixed test
driver presentation is selected. It never loads provider credentials or creates
a real profile/grant. Publish its separate evidence; do not modify the sealed run.

Then publish final source/change manifests and an acceptance matrix, update README
and manual UAT status, and verify the three historical journal hashes again. Human
manual acceptance and any separately authorized live work remain distinct gates.
No real Kimi call, fourth smoke, credential/profile access, financial mutation or
real learner-state migration is authorized.
