# Milestone 6B: shared harness/domain integration, offline and inactive

This phase integrates the two existing exercises. It does not implement the
6C catalog/browser lifecycle or grant 6D activation. The v4 browser constructor,
server admission and catalog activation barriers from 6A remain intact. No real
learner database was opened for writes or migrated. No real-provider launcher,
grant, credential loader or financial journal is changed.

## Authority and immutable versions

`harness/domain_binding.py` resolves v4 behavior from the persisted catalog
binding: logical exercise, approved source version, domain version and contract
hash. The closed registry supplies the implementation. Revoked/unapproved sources,
unknown versions, changed hashes, mismatched targets and damaged evidence fail
closed. There is no module name, verifier or policy option in learner/tool input.

The three 6A domain definition files and both numerical verifiers are unchanged
byte-for-byte. Existing version-1 hashes therefore retain their meaning. Legacy
source-free Ponder host aliases remain compatibility entry points; they cannot
create a v4 catalog binding or reading/closure evidence. v4 session creation and
browser selection remain unavailable in this phase.

The existing harness delegates quantity names, strict numeric parsing,
verification, representation handling and canonical text to these packages. It
still owns every attempt, transition, eligibility decision and slot write.
Supported-gap applicability and exposure/provenance adapters remain the existing
policy. They are not inferred from package metadata or model output. Incomplete
work, arithmetic representation checks, unsupported repeated gaps and prior
answer exposure retain their previous behavior.

## Canonical selection and request freshness

v4 wire IDs are domain/version scoped, for example
`integer_addition_v1@1/hint:H1`. The model supplies only `instruction_id` and
`diagnosis`. The current catalog narrows the available actions; only the existing
`sem_execucao` intervention diagnosis is offered/accepted. Canonical text comes
from the registered package. The wire's ID-to-text mapping is also checked, not
trusted as a replacement source of instructions. Legacy wire IDs remain supported
by legacy sessions and their existing regression probes.

The request carries the immutable catalog identity and an opaque active-frame
digest. It contains no verifier numbers, mastery records, source excerpts, private
solutions, drafts or other exercises' work. A supplied learner production must
match the active attempt's captured submission. The digest binds the session,
attempt, phase, assistance, stopped state and committed event counts. Changes to
an unrelated exercise do not invalidate it.

Freshness is checked at worker binding, before model execution, in the tool guard
and again inside the harness write transaction. A previously accepted logical
operation cannot be redispatched after restart. One-use argument-bound tickets,
the independent exact serialized-request gate, generation budgets and accounting
are reused. No worker history is reused between exercises.

## Source validation inside the worker

6A catalog validation read the original Ponder file. The isolated worker forbids
that filesystem access. The supervisor continues to verify the original before
constructing a v4 request. Worker-side catalog/source-boundary validation checks
the persisted Ponder rows against the exact fixed evidence digest already used
by the existing closed-source harness. Queries include only Ponder evidence IDs.
No filesystem allowance was added to the worker, and no source content is added
to the request. Migration still verifies the original before committing v4.

## Focused verification and scope of evidence

`tests.learning_os.run_domain_focused` runs the original 46 tests, all 224 tests
selected for 6A (38 overlap with the original runner), additional security
compatibility tests, new domain-binding/selection regressions, and the existing
Ponder and arithmetic actual-Hermes HTTPS integrations. Each stage uses the
existing owned-process runner, sanitized per-test telemetry and 600-second cap.
Application bytes are checked between stages; runtime/dependency content is
fingerprinted at aggregate boundaries. Historical journals/reports are checked
without modifying them. JSON artifacts are diagnostic evidence, not activation
authority.

New runtime checks use the actual pinned `AIAgent.run_conversation`, discovered
plugin hooks/middleware, SDK serialization, independent gate and synthetic local
TLS forwarder. Negative probes cover dirty history, `api_content`, system/prefill
and request overrides, explicit private reasoning/tool callbacks, removed request
middleware, auxiliary paths, other-domain IDs, stale bindings, consumed operation
replay and provider errors. The canonical learner output and summaries contain
only harness-authorized text/evidence. Browser v4 rendering is deliberately not
introduced or certified here.

The initial new runtime-test failure is preserved separately as
`learning-os-m6b-initial-test-failure.json`. Two tests expected the wrong exception
base class; a third assumed a reasoning callback would be emitted by a
non-streaming path even though this Hermes commit suppresses it when a stream
callback exists. The corrected tests assert exact `ForwardingError` codes and
explicitly inject the private callback. No production security assertion was
removed. A restricted Windows Restart Manager probe also required the same
execution permission used for 6A; its cleanup assertion is unchanged.

See `learning-os-m6b-results.json`, stage artifacts and the changed-file manifest
for the final executed inventory, counts, fingerprints and integrity evidence.
Full Milestone 6 certification, browser acceptance and activation remain pending.

Final focused execution: **361 distinct Python tests, 10 stages, zero failures,
errors, skips, timeouts or cleanup errors**. All final fingerprints matched.

| Executed group | Tests |
|---|---:|
| Original core/adapter/installed-Hermes regressions | 46 |
| Session, ingestion, selection, surface, 6A and new domain units | 213 |
| Authorization, transport, response, activation and launcher compatibility | 72 |
| New v4 actual-Hermes/local-HTTPS integration | 10 |
| Existing arithmetic actual-Hermes/local-HTTPS integration | 8 |
| Existing Ponder actual-Hermes/local-HTTPS integration | 12 |
| Total, counting each original regression once | 361 |

All 224 tests selected in 6A are included. There are 37 new tests (27 unit and
10 runtime); the remaining tests are existing regressions. Browser checks were
not run in 6B, and no v4 browser acceptance is claimed. The 10 stage records
include exact test identities, timings, subprocess exits and cleanup evidence.

## Remaining gates

- 6C needs separately authorized browser/catalog session creation and lifecycle,
  source ownership/closure and safe rendering tests for both bindings.
- 6D must include the new domain tests in the exhaustive mandatory inventory and
  complete Python, browser, isolation, accounting, cleanup and fingerprint checks.
- No real-provider request or fourth authorization is permitted.
- The future normal Windows launcher without full development certification on
  every ordinary start remains a separate V1 requirement. Current fresh
  certification/integrity requirements are unchanged.
