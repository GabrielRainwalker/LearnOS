# Milestone 6A: trusted domain/catalog foundation (offline, inactive)

This implements only the approved phase 6A. It adds no browser exercise selector,
new exercise, provider, programming execution or automatic source approval.
Phases 6B, 6C and 6D require separate authorization. Full Milestone 6 certification
has not run. The historical 632-test / 720-browser-check certificate is preserved
as evidence of its original snapshot, not certification of these code changes.

## Contracts and catalog

The closed registry contains exactly `crystallography_v1@1` and
`integer_addition_v1@1`. Their adapters call the existing, unchanged verifiers.
They expose strict submission schemas, reuse the existing numeric parsers,
declare supported representations and existing hint levels, and resolve only
the existing canonical instructions. They cannot write slots or transition state.
Contract hashes bind capability metadata, target, canonical text, verifier bytes
and domain contract/adapter/registry implementation bytes. A stale hash fails
closed; a changed implementation cannot silently inherit a persisted pin.

The internal catalog contains only existing Ponder/Kiselev exercise versions.
It returns metadata, source-authorization status and `activation_permitted:false`.
It contains no verbatim book text, translation, hints, numerical oracle, private
solution, learner production or mastery records. Catalog metadata never replaces
the original source approval, evidence validation or review-context closure.
Unrecognized pending package records remain quarantined. An unrecognized approved
package or unsupported historical target blocks migration instead of inventing
authority or deleting records.

## Explicit migration, never an ordinary startup action

`learning_os.ingestion.storage.upgrade_catalog(store)` is a trusted host API,
not a tool or HTTP route. No launcher calls it. Do not use it on actual learner
state before the later integration and full certification are approved and pass.
Development/tests migrate only temporary databases.

The existing v1/v2/v3 paths remain. An ordinary Store open does not migrate v3 to
v4. An existing v4 database is validated on open, including exact expected tables,
indexes, triggers and constraints, SQLite integrity/foreign keys, cross-session
attempt ownership, domain/source pins and required exposure mappings. A number
changed to `4` without the complete schema is rejected, as are later versions.

The v3 -> v4 migration uses one `BEGIN IMMEDIATE` transaction, a Store lock,
validated reference DDL, explicit commit/rollback and restored FK enforcement.
It rejects an already active transaction or disabled FK enforcement. It never
uses executescript against the caller database. The package table rebuild keeps
old fields, hashes and rowids, adding an immutable logical exercise key and
uniqueness by source + logical exercise + version. Child tables keep their IDs.
The existing approval, translation and exposure guards are recreated within the
same transaction and checked before commit.

New metadata tables are `exercise_catalog`, `catalog_bindings`,
`answer_exposure_scopes` and `catalog_migration`. Session bindings pin the logical
exercise, exact source package/hash/version, domain ID/version and contract hash.
They preserve existing target/item/session IDs, attempts, parent links, drafts,
assistance, accepted turns, submissions, slots and source closure records.
No reading proof or independent attempt is synthesized by migration.

Fault tests cover every migration checkpoint, failed commit and abrupt process
exit before commit. SQLite hot-journal recovery must restore v3; a later explicit
migration succeeds. Duplicate migration/binding is idempotent; conflicting binding
is rejected. A financial schema cannot be migrated as a learner database.

## Exposure attribution without erasing history

v3 `exposed()` applied a global restriction to the single Kiselev item. Every
historical exposure remains append-only. Migration records direct attribution
and preserves that old Kiselev restriction even for an unattributable legacy
package; it does not reinterpret an old answer view as statement-only reading.
The migration marker lets validation detect missing required historical scopes.

New exposure mappings commit in the same transaction as exposure capture, using
an AFTER INSERT trigger. New unrelated quarantined packages do not contaminate
Kiselev; versions of the same Kiselev exercise share its exposure restriction.
The v4 summary queries exercise-scoped kinds. Statement, answer-page and deliberate
solution views remain distinct, and prior-answer exposure remains separate from
H1. Numeric/assisted evidence rules and canonical text are unchanged.

## Activation boundary and deferred work

All v4 SurfaceSession and LocalSurface construction is refused with
`catalog_surface_uncertified`, including old acceptance permits. Existing surface
capabilities are also refused if their database changes to v4. New v4 session
creation is blocked; only already-bound historical sessions can be inspected or
resumed through trusted harness APIs in offline tests. There is no new launcher,
browser route, source capability, model tool or dispatch authorization.

Actual Hermes integration of the new descriptors, exercise selection/pause,
per-exercise browser-context transitions and full browser/security certification
are deferred. The new tests must be incorporated into that mandatory aggregate
before v4 activation. Python audit guards/Windows Jobs are not a sandbox for
learner code; programming remains unsupported.

The future V1 product requirement remains: a normal Windows launcher/shortcut
must not rerun the entire development certification on every ordinary startup.
Its release-certification/integrity design needs separate approval. Phase 6A
does not weaken the current fresh-certification or runtime integrity policy,
and a saved JSON report is never an activation capability.

## Focused verification

New tests are `tests.learning_os.test_domain_packages` and
`tests.learning_os.test_multi_exercise_storage`. Use the configured core Python
with `-B -X utf8 -m unittest` to run them. Tests require the existing authorized
local PDF, extract only the selected page, and persist it only in temporary
databases. No purchased contents are embedded in the new test files or reports.

The focused regression report lists each executed suite/test and timings. The
original regression runner separately exercises the pinned installed Hermes with
isolated temporary home and stubbed transport. These are focused checks, not a
complete offline certification or permission to start a v4 learner session.

Integrity reporting stores only unchanged/changed booleans for real learner and
historical files. Private before-hashes are outside the repository. No learner
database, learner record, book extraction or real credential is a Git artifact.
