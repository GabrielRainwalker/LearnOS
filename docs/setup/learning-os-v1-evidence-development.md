# Evidence and explicit reviews: offline V1 extension

This development record is not release authority. The complete owner goal expands
the old narrow V1 scope, including usable reviews; existing ADR files remain
unchanged. ADR-002's slot, assistance and scheduling admission requirements still
apply. No automatic review intervals or new mastery rules have been introduced.

The final offline snapshot passed exhaustive certification and actual-seal UAT
on 2026-10-27; see [release evidence](learning-os-v1-offline-release.md).
Human acceptance and live-provider activation remain unapproved.

## One learner database and one harness

The explicit, transactional v4-to-v5 extension adds immutable study episodes,
attempt-role bindings, completion records, accepted hint events, review dates and
review outcomes. Opening a v4 profile never performs migration. V5 is released
only for explicitly created new profiles; its DDL hash rejects earlier incompatible
development snapshots rather than repairing them. No real learner state is
opened or migrated by development tests.

Each goal retains ownership of all of its attempts and slots. An independently
approved different task may supply a novel-execution binding, but its separate
catalog session does not own or receive that attempt. The original database
cross-session ownership invariant remains unchanged. The model sees only the
active public task and operational request projection. Role, episode, source,
schedule and mastery writes are trusted harness operations, absent from tools.

An incomplete attempt keeps its identity. A hinted retry inherits assistance and
its parent task. One unaided correct initial attempt fills at most one declared
slot. Novel execution requires a genuinely different, previously unattempted and
unassisted challenge, not a new label or reordered operands. Later retrieval
requires a distinct supervisor opening after completion of the prerequisite
proofs; restarting an incomplete production does not establish later retrieval.
The host records completion time, and detected clock rollback fails closed.

## Answer exposure and new practice

Import/review of an unclassified full page remains answer-exposed. It cannot be
cleared to create independence. A separate generated-practice manifest binds
different exact parameters to the original approved reference, with separate
human review and a visibly derived Portuguese question. It never claims that
the new question appeared verbatim in the PDF. Parent answer history is retained.
Known aliases and prior assistance still prevent false independence. A private
parent solution is never offered as the generated question's solution.

## Browser workflow

After a stopped goal's independent closed production, the summary lists only
eligible approved novel tasks. Selecting one persists an intent; no attempt
starts until the existing supervisor destroys the owned Edge context and returns
the matching closure proof. Server-side source revocation remains independently
required. This includes popups, old capabilities and active-task references.

After independent novel execution, a later application opening may offer closed
retrieval. The same owned-context destruction is required. No model generation
is needed for task selection, correct/incomplete submissions, retrieval or dates.
An incorrect supported response uses the actual Hermes/mock canonical-ID path;
Continue uses the already-authorized deterministic retry in the new workspace.

Only after all declared independent proofs may the learner explicitly choose a
future local date. The browser serializes that choice as UTC. No date is prefilled,
recommended or generated automatically. A due review requires another explicit
learner operation and closure proof. Its result is history, not a fourth mastery
slot, and never silently creates another date or erases earlier evidence.

Restart abandons pending unproven closure intents without creating attempts.
Committed actions and dates recover from SQLite and the existing request journal;
GET reconciliation never replays a POST or model request. Historical statements,
attempts, assistance and exposure remain distinct from current task status.

### Independent recall must not re-display previous learner answers

The first exhaustive V1 run was deliberately invalidated after 38 completed stages
when a new review-history defect was found. The prior session projection returned
all of a goal's submitted work, including the old correct answer during later
retrieval. Existing source/gold-sentinel tests did not cover learner-authored past
answers to the same task. This would invalidate independence even though it was
not model-authored output. No release was issued from that incomplete run.

The corrected projection restricts a new evidence context to its own attempt and
explicit retry ancestry. Accepted instruction history starts at that context's
authorized begin operation. Earlier rows remain private in SQLite. An abandoned
saved draft is archived atomically before switching tasks, and its text/values
cannot prefill the new form. The immutable draft archive has no browser route.
Public history exposes role, outcome and actual assistance events without answers.

Request identities are additionally bound in the existing surface journal to
their evidence context. A previously accepted H1 receipt cannot be recovered by
POST replay into a new independent task. Related completed catalog histories
cannot be opened while another related source-closed attempt is active. Context
destruction and server revocation remain separate prerequisites; neither filtering
history nor a request-context record replaces either boundary.

## Limits

The trusted packages verify bounded numerical work and fixed reference trace
predictions, not general arithmetic, physics, program execution or conceptual
understanding. A different study opening is recorded, not a scientifically
validated retention interval. Outside assistance and arbitrary trusted-code
modification remain outside the local isolation guarantee. Real Kimi calls,
credentials, live grants and historical financial mutation remain forbidden.

Development failures, including an initial ownership-guard rejection and a mixed
Python/JavaScript snapshot during browser testing, remain diagnostic evidence.
Only a later unchanged exhaustive run can authorize an offline release.
