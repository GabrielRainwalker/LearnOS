# Offline browser reliability diagnosis

This is development evidence, not release authority. No real provider, credential,
learner database or historical financial journal was opened or changed.

## Distinct failures

The exhaustive run `9b87d3e59b974563a7258a67e9f9af13` passed the original
regressions and the first two legacy browser partitions, then failed the third.
Startup failures and a later browser-close timeout are preserved in its stage
telemetry. All owned processes were drained and scratch removed. No release was
issued. The numeric code `0xC000022D` means `STATUS_RETRY`, as independently
resolved through the installed Windows message table. It does not establish
memory exhaustion; no resource-exhaustion event was found.

A separate deterministic defect became visible after the driver correctly
waited for the actual UI pending flag: `refresh()` treated an explicit source
GET denial like a transient connection failure. `recoverProgress()` therefore
looped indefinitely after the missing-source negative test. The server correctly
refused independent production, but the UI never left pending recovery.

The correction handles source HTTP 403 as completed negative admission: discard
source nodes, keep source admission false and Start disabled, render only a fixed
safe status, and offer an explicit read-only reverification. No start POST,
closure proof, attempt, hint or model call is automatically repeated. Successful
reverification still requires a separate, verified context closure before any
attempt can begin. Transient transport failure retains conservative reconciliation.

## Startup differential

The isolated environment previously mapped USERPROFILE, HOME, APPDATA,
LOCALAPPDATA, TEMP and TMP to the same directory. The pre-page launch diagnostic
`8226a28a92de4393b3863422f7ae030f` reproduced failure on launch 6. Its actual SDK
exception reports `PathService` key 112, Windows `0x3F0`, and refusal of DevTools
because the data directory could not be established as non-default, despite
Playwright supplying a unique temporary `--user-data-dir`. No page had opened;
the captured launch text contains no learner/model content or credentials.

With distinct existing disposable Windows directories, diagnostic
`54ce2faae3764a0798da0f51f6f7b270` passed 20/20 launches and closes. Returning to
the old environment reproduced the same refusal on launch 14 in
`6e641ec68c884658811b7db19cdbc120`. This establishes a reproducible environmental
compatibility problem; it does not prove every internal Edge race or guarantee
that unrelated operating-system failures are impossible.

Chromium's documented implementation rejects debugging when default-directory
status is unknown as well as when it is true. See the primary source:
[remote_debugging_server.cc](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/browser/devtools/remote_debugging_server.cc).
This is explanatory upstream evidence, not a substitute for testing the installed
Edge bytes. No default-directory check, browser security feature or deadline was
disabled. No SDK or Hermes source was changed.

`isolated_browser_env()` now creates distinct profile, roaming/local application
data and temporary directories beneath the same owner's exclusive temporary
root. BrowserOwner and the older certification browser launcher reuse it.
Hermes and forwarder environments are unchanged. Normal context acknowledgment,
zero exit, descendant joins, handle release and scratch removal remain mandatory.
Startup-stage labels and numeric owned-process diagnostics retain primary errors
without raw model text. Cleanup failure no longer hides a startup failure.

## Verification checkpoint

- 24 focused Python tests passed in 6.461 seconds, no failures/errors/skips.
- `f00a4b5bc57f4bddb00f68ad1680de82`: production broker, old missing-source
  negative test and new explicit read-only source recovery all passed.
- `090a0d21aab74952acfbb9839f980064`: all five original third-partition cases
  plus the new source-recovery case passed, including headed Edge, production
  broker, uncertain acknowledgment and terminated owner. Same original deadlines.
- Earlier failed diagnostics remain preserved under
  `learning-os-v1-startup-diagnostics/`; they are never relabeled as passing runs.

These are focused diagnostics only. A fresh exhaustive matching-fingerprint run
and positive sealed-release startup verification are still required.

## Final unchanged-snapshot verification — 2026-10-27

That remaining gate is now satisfied by fresh run
`17db06b747724b18826fcdfc78a4f9ef`: all 150 stages passed, with 1,189 Python tests,
2,056 browser/renderer checks, matching final fingerprints and zero failures,
errors, skips, timeouts or cleanup errors. Supplementary actual-seal run
`32b04375479d406390f366e31bb84c2b` then passed two ordinary openings and 43 checks,
using the actual desktop admission, Edge owner and Hermes/HTTPS mock. The real
release did not invoke development certification on ordinary startup.

These passing observations do not prove a vendor-internal cause for every
historical intermittent Edge close failure. Normal acknowledgment, zero exit,
descendant/handle/scratch cleanup and source revocation remain mandatory; any
future uncertain closure still denies independent production. Human acceptance
and real-provider activation remain separate, unapproved gates.
