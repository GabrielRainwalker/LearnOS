# Offline local surface — second Learning_OS milestone

This milestone uses the existing deterministic Ponder harness and the installed
Hermes commit `eb8d21f482142c236550762ebdb5df4004c39696`. It adds a minimal localhost
browser, not another agent runtime. Native Hermes CLI activation remains refused.
Existing ADRs, skills, learning materials, reference repositories and live profiles
are unchanged. Live-provider forwarding and credential handling are unimplemented.

## Independent boundaries

The host captures original learner input with a durable application request ID.
Only the existing harness verifies numbers, changes pedagogical state and writes
mastery slots. Hermes proposes a strict tutor tool action; it cannot submit learner
evidence. A complete assisted correction retains its parent and H2 and earns no slot.
An incomplete initial submission remains the same initial attempt without assistance.

Every generation uses a new temporary Hermes home, sanitized environment, explicit
temporary native SessionDB, fresh conversation history and only the tutor tool.
Installed plugin registration, AIAgent, SDK serialization, streaming and native tool
dispatch are exercised. The adapter binds runtime identity in execution middleware,
creates an exact one-use guard ticket, and consumes it inside the handler. This
supports the actual-loop and direct-dispatch orderings; missing authorization denies.

Model-input isolation is independent of output isolation. Request middleware
replaces all model-influencing fields with a host-authored request. An independent
localhost HTTP gate checks the actual serialized SDK body and private per-request
admission before returning a deterministic model stub. Middleware errors can fail
open in Hermes; the gate still refuses the resulting request. No forwarding code
exists. Auxiliary calls without admission are refused, and alternate outbound
connections/DNS/processes are blocked by the worker guard. Only the exact gate
endpoint and newly allocated, peer-verified internal Windows socket pairs are allowed.

Both skills are audited by exact hashes in `projection.py`. Closed requests receive
an authored operational projection, never the full skill documents. The
crystallography formulas and angle explanation, protocol hint teaching descriptions,
document references, gold values, tolerances, private verification records and
mastery fields are excluded. Learner-authored equations/numbers retain their
provenance. The existing public Ponder target names the requested calculation;
this fixture does not test unprompted formula selection. Canonical intervention
choices enter context only after the harness has recorded a failed attempt.

Raw streamed content, reasoning, native final prose, tool events, errors, stdout,
stderr and transcripts remain private in the worker. The browser receives accepted
canonical SQLite instructions, a fixed public state projection and fixed receipts.
There are no transcript, source, reasoning, tool, log, file or provider routes. The
page uses textContent, restrictive CSP, no external assets, no-store responses,
loopback binding, exact Host/Origin checks and a private local session capability.
Only that capability is stored in browser sessionStorage; no conversation is stored.

## Persistence, restart and budget

The existing harness schema is unchanged. A separate surface SQLite journal stores
request identity, operation kind, body hash, completion status and whitelisted
receipt. It does not write mastery or store raw model transcripts. Exact replay
returns the cached receipt without another generation; conflicting replay is refused.

Restart recovers accepted actions committed before response delivery. Interrupted
requests without an accepted action remain interrupted and are never regenerated
automatically. The next operation requires explicit learner input. Attempts,
assistance and accepted instruction history come from the harness database.

Successful/incomplete numeric submissions, stop and cached replay use zero model
generations. An ordinary accepted tutor action uses one stub generation. A repair
uses at most two, with one persistent policy-turn identity and a fixed validation
code in the second projected request. No verifier or second-model call is made.

## Reproduce and activate

From the repository root, this command runs fresh certification and then serves the
offline interface only if every mandatory check passes:

```powershell
.\scripts\start-learning-os-surface.ps1 `
  -EnableOfflineSurface `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
```

Open the printed localhost URL. Ctrl+C closes the server. Without
`-EnableOfflineSurface`, the same command certifies only and opens no learner server.
`-StateDirectory` selects dedicated Learning_OS state; the default is the ignored
`.learning-os-offline-state` directory. It never targets a Hermes profile. To attach
the previous slice, place its separate Learning_OS database at
`<StateDirectory>/learning-os.sqlite3`; the existing Ponder session is resumed rather
than reset. Do not copy a native Hermes transcript database there.

The original test command remains available. Its optional `-Surface` switch and
the three browser path arguments run the same full certification without activation.

Activation is disabled by default. Certification runs all original 46 tests,
additional unit/security tests, real-Hermes SDK/auxiliary negative probes and fresh
headless browser checks including restart. No skips are allowed. Code, loaded
dependency/bytecode files, configuration paths, executables and both skill hashes
are bound to the run and checked before/after certification and before generation.
The generated `learning-os-surface-results.json` is diagnostic only: it is never
loaded as authority. Activation requires the successful supervisor's in-process
permit. Edited/stale reports cannot activate the surface. Missing browser/runtime
dependencies, test failures or fingerprint changes fail closed.

## Security scope and remaining gates

The browser is a single-learner local interface, not a multi-user service. Local
session capabilities are not provider credentials. Audit containment covers the
pinned trusted Python runtime; it is not an OS sandbox against arbitrary malicious
native code, a hostile local administrator or user edits that bypass the launcher.
The certificate applies to the exact offline configuration tested, not to other
providers, toolsets, native CLI displays or arbitrary Hermes plugins.

External learner assistance cannot be prevented. The model could independently
know/derive a formula; deterministic output validation prevents exposing an
unauthorized action through this surface. Accepted hint history remains visible
on an assisted retry, which the existing harness excludes from independent evidence.
Numerical success checks the existing minimal work format, not conceptual mastery.

Live-provider certification, credentials, ingestion/PDFs, the evidence corpus,
novel execution, later retrieval, scheduling and full V1 acceptance remain outside
this milestone. A live provider would need separate transport/network certification;
this implementation has no switch that enables one.

## Final offline results and file manifest

The latest fresh launcher certification passed **99 Python tests**: the original
38 unit/adapter + 8 installed-boundary tests, 32 additional unit/security tests,
and 21 actual-Hermes conversation/SDK integration tests. All failures, errors and
skips are zero. Fresh browser acceptance passed **53 checks** across first-session
and restarted-session runs, using two total stub generations for the Ponder path.
Input isolation and learner-output isolation passed independently; Kimi calls: zero.
The initial milestone launcher separately served HTTP 200 on localhost; that test
instance was closed. The latest run certified only and did not start a learner server.

The first combined certification correctly refused activation when a newly added
SQLite audit guard rejected Hermes' scratch read-only URI. The final guard permits
only the exact scratch `hermes-state.db?mode=ro` URI, with regression tests denying
other URI modes/targets. A subsequent final review added type-sensitive serialized
request comparison. The passing report corresponds to that final code, not an
earlier partial or interrupted run. The report never authorizes future activation.

Changed existing files:

- `.gitignore`
- `learning_os/hermes/harness_plugin/__init__.py`
- `learning_os/hermes/harness_plugin/adapter.py`
- `scripts/test-learning-os.ps1`
- `tests/learning_os/run_offline.py`

Added files:

- `learning_os/surface/__init__.py`
- `learning_os/surface/projection.py`
- `learning_os/surface/model_gate.py`
- `learning_os/surface/session.py`
- `learning_os/surface/worker.py`
- `learning_os/surface/server.py`
- `learning_os/surface/index.html`
- `learning_os/surface/certification.py`
- `learning_os/domains/ponder.py`
- `tests/learning_os/test_authorization.py`
- `tests/learning_os/test_surface.py`
- `tests/learning_os/test_surface_activation.py`
- `tests/learning_os/surface_probe_worker.py`
- `tests/learning_os/surface_runtime_checks.py`
- `tests/learning_os/surface_browser_runner.py`
- `tests/learning_os/surface_browser_checks.cjs`
- `scripts/start-learning-os-surface.ps1`
- `docs/setup/learning-os-surface.md`
- `docs/setup/learning-os-surface-results.json`

There are no remaining blockers for this pinned offline milestone. Live provider,
native CLI and full V1 acceptance remain outside the certification. Hashing the
installed code/dependencies and running mandatory tests makes activation slower
than a normal application launch; it introduces no paid model calls.

## Public Ponder inputs and refresh feedback (2026-10-13)

Manual testing found two presentation gaps. The executable regression fixture and
browser projection omitted the public givens from the canonical Ponder closed
prompt: Cu/CFC, a = 0.3615 nm, planes (111), wavelength = 0.1542 nm, order n = 1.
`learning_os/domains/ponder.py` now holds only these public inputs, tested against
the fixture's new `public_parameters` section. The browser renders them with
textContent. No formulas, answers, tolerances or private verifier/mastery records
are added to the public response. Model request assembly is unchanged.

Incomplete feedback previously existed only as a POST receipt on the page. SQLite
already persisted the incomplete initial attempt and the session API returned its
status. A read-only inspection of the dedicated application database confirmed one
incomplete initial attempt in ClosedAttempt with hint none. Page initialization
now reconstructs fixed incomplete/correct feedback from that persisted status;
operation receipts still take precedence immediately after a submission. Refresh
does not submit work or create an attempt. Reopening SQLite and continuing partial
work preserve the same identity, production, values and unassisted history.

No harness/schema migration, policy, ADR, skill, reference or live-profile change
is needed. Restart the existing launcher to load the revised page and obtain fresh
certification for the changed application fingerprint; retain the state directory.

Fresh mandatory certification passed all original 46 regressions, 32 surface
unit/security tests (including two new regressions), 21 installed-Hermes integration
tests and 53 browser checks (including seven new checks). Failures/errors/skips:
zero. Browser checks cover the public inputs, incomplete feedback after F5/back,
unassisted continuation, restart, and absence of private exercise data from DOM,
responses, console and storage. Model-input and learner-output isolation passed
independently. Kimi calls: zero; live-provider/native CLI activation remains disabled.
The diagnostic JSON was regenerated; activation still requires a fresh successful
supervisor, not a saved report. There are no blockers for this offline correction.
