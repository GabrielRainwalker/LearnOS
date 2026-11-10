# First deterministic Learning_OS slice

This is the approved Ponder regression slice, not full V1 acceptance. Hermes remains
the agent runtime. Existing architecture, ADRs, skills, reference repositories and
learning materials are unchanged. Nothing is installed into the live Hermes profile.
Learner-facing activation is disabled.

## Implemented behavior

The core uses Python's standard library and a separate SQLite database. It accepts
trusted host operations for exercise setup and original learner-input capture, and
strict `TutorTurn` proposals for deterministic validation. No model-facing operation
can create an exercise, submit learner evidence, write eligibility or write slots.

The supported path is `ClosedAttempt → Diagnose → Intervene → ClosedAttempt` and
stop. Other V1 transitions are rejected. Hint instructions are fixed Portuguese
templates; one accepted action is permitted per runtime turn. Extra fields,
wrong phases, decreasing assistance, early reveal and noncanonical instructions
are rejected. The second instruction-format violation uses the canonical template;
the second other violation ends the exercise. Internal notes never enter accepted
output. Source visibility is always hidden in this slice.

Learner input is a JSON object containing only `production` (nonempty text) and
`values` (an object with optional `dhkl_nm`, `theta_deg`, `two_theta_deg`). Provided
numbers must be finite decimal values; decimal-comma strings and booleans are
rejected. Missing quantities keep the initial attempt incomplete, with the same
identity and no diagnosis. A missing `=` in initial production also keeps it
incomplete. This is a format check, not verification of the symbolic derivation.
Success means numeric agreement and that minimal production format; it does not
establish conceptual understanding or fluency.

The Decimal verifier is independent of Hermes and the LLM. It applies the planned
tolerances (±0.02 nm for dhkl, ±0.05° for each angle). Reference numbers live only
in the verifier and offline fixtures. The injected context contains verification
booleans and missing-quantity names, never reference answers. Learner-authored
numbers can naturally appear in the original learner message.

After an accepted intervention and retry, a new attempt points to its parent and
retains the persisted hint level. A correction may inherit unchanged numeric
quantities for verification, but cannot count as fresh independent production.
The Ponder correction is numerically accepted with H2 and fills no mastery slots.
Even an H0 retry of the same item cannot fill a slot. A fresh, complete, correct,
unaided initial attempt can fill only `closed_production`; the other fluency slots
are outside this slice. Model prose and forged tool fields never fill slots.

SQLite stores targets, attempts, original-input events, accepted actions, slots
and violations. It does not duplicate Hermes' conversation transcript or contain
a scheduling table. Replayed learner input with the same runtime turn identity is
idempotent; conflicting replay is rejected. Restart preserves pending attempts,
parents and assistance. Rebinding the same target/item to another session is
refused, preventing an assistance reset. This database represents one learner;
multi-learner routing is outside this slice. Unsupported or unrelated existing
databases are refused before schema creation.

## Verified Hermes interfaces

The offline runner checks the installed Git HEAD before loading any Hermes module:
`eb8d21f482142c236550762ebdb5df4004c39696`.
It uses that installation's plugin discovery and registration, not a copied runtime.

| Installed interface | Use and verified limit |
| --- | --- |
| `PluginContext.get_config`, `register_tool`, `register_hook`, `register_middleware` | Real plugin discovery from an isolated temporary Hermes home. Default activation is off; explicit offline configuration permits fixture binding only. |
| `pre_llm_call` | Captures original learner JSON with runtime-owned session/turn IDs and reinserts compact persisted state. It observes context; it cannot reliably veto an outgoing LLM request. |
| `pre_tool_call` | Blocks other tools in the bound offline exercise; validates and canonicalizes the tutor proposal before dispatch. |
| `tool_execution` middleware | Receives runtime session, turn and call IDs missing from the tool handler signature. A one-use admission ticket and a private execution context authorize the handler. Direct registry bypass is rejected. |
| Tool registry | Tool results are serialized JSON strings, matching this commit's dispatch contract. |
| `build_api_messages` | Actual assembled API messages replay prior `content` and `api_content`. Removing source text only from the latest injection does not isolate the model. |
| `transform_llm_output` | Projects final text to an accepted instruction or a withheld message. It cannot retract text already streamed. |
| Native `CLIStreamMixin._stream_delta` | Negative probe captures unvalidated source-bearing prose at the display sink before any final transform. Native activation is unconditionally refused. |

Offline history/wire admission is a trusted fixture API: it admits exact message
fingerprints. Wire assertions run at the stub boundary on assembled messages.
These APIs are not a source classifier or a production isolation mechanism.
The plugin is deliberately outside `.hermes/plugins`; it is copied only into a
temporary home by tests. It must not be installed for learner use at this stage.

## Reproduce the offline checks

Core and adapter unit tests require no Hermes dependencies:

```powershell
& '<Python executable>' -B -X utf8 -m unittest tests.learning_os.test_harness tests.learning_os.test_adapter -v
```

Run from the repository root. The full pinned boundary suite needs the existing
Hermes source, interpreter and dependency directory, explicitly supplied:

```powershell
.\scripts\test-learning-os.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages'
```

The parent checks the Git commit and runs standard-library tests. The child uses
`-I -S -B`, a sanitized environment and temporary HOME/HERMES_HOME/APPDATA paths.
Audit guards reject network/DNS, subprocesses, credential/profile file opens and
writes outside scratch. Production bootstrap, dotenv/profile secret loading and
version subprocess probes are replaced with test stubs before runtime imports.
No real learning-os profile or Kimi provider is loaded. Guard self-tests attempt
DNS and a nonexistent scratch `.env` read and confirm rejection; those two
expected events are separate from unexpected guard events.

The machine-readable latest result is [learning-os-slice-results.json](learning-os-slice-results.json).
The final suite has 38 core/adapter tests and 8 installed-Hermes boundary tests:
46 passed, zero failures, errors or skips; zero Kimi calls and zero unexpected
guard events.

## Acceptance gates and limits

| Gate | Result |
| --- | --- |
| Deterministic Ponder path, numeric correction, assistance exclusion, no agenda | Passed offline. |
| Pending initial identity, assisted parent identity, restart, replay and strict contracts | Passed offline. |
| Unauthorized tools/fields/prose cannot write mastery; unaided positive control fills only one slot | Passed offline. |
| Installed plugin registration, real guard/middleware/registry dispatch and final-text interception | Passed at individual runtime boundaries. |
| Outgoing model context and visible native output source isolation | Failed negative probes; activation remains disabled. |
| End-to-end Hermes conversation-loop stub, actual compressor, native transcript scroll, all display/log paths | Not certified. The compacted-history test supplies shortened history and verifies state reinjection; it does not run the compressor. |
| Full V1 evidence/provenance corpus, novel execution, later retrieval, model selection, source UI and ingestion | Outside this approved slice; no full V1 acceptance. |

The deterministic milestone criteria pass. The learner-facing integration milestone
does not pass because its hard isolation gate is open. A future certified surface
must enforce source-free outgoing context and render only validated output across
streaming, tool progress, reasoning, transcript/history and errors. The existing
architecture already allows a minimal renderer after surface probes fail; none is
implemented here. No ADR was changed to waive the gate. The fixture diagnosis
`sem_execucao` is an expected model proposal, not an automatic inference from the
numeric verifier. Deployment, live model quality and token costs remain untested.

Implementation order was offline contracts/regression tests, strict core and numeric
verification, transactional persistence/mastery guard, installed-source inspection,
then the disabled plugin and guarded real-interface probes. Compact injected state
avoids transcript/source duplication; no additional LLM verification calls are used.

## Exact file manifest

Modified existing file:

- `.gitignore` (generated Python/SQLite files only).

Added files:

- `learning_os/__init__.py`
- `learning_os/domains/__init__.py`
- `learning_os/domains/crystallography.py`
- `learning_os/harness/__init__.py`
- `learning_os/harness/contracts.py`
- `learning_os/harness/policy.py`
- `learning_os/harness/store.py`
- `learning_os/hermes/__init__.py`
- `learning_os/hermes/harness_plugin/__init__.py`
- `learning_os/hermes/harness_plugin/adapter.py`
- `learning_os/hermes/harness_plugin/plugin.yaml`
- `tests/__init__.py`
- `tests/learning_os/__init__.py`
- `tests/learning_os/fixtures/ponder_bragg_2theta.json`
- `tests/learning_os/test_harness.py`
- `tests/learning_os/test_adapter.py`
- `tests/learning_os/run_offline.py`
- `tests/learning_os/runtime_checks.py`
- `scripts/test-learning-os.ps1`
- `docs/setup/learning-os-harness-slice.md`
- `docs/setup/learning-os-slice-results.json`
