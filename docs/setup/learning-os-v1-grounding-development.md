# Reviewed grounding — offline development checkpoint

This development record is not release authority or full V1 human acceptance.
The implemented offline snapshot subsequently passed exhaustive certification
and actual-seal ordinary-startup UAT on 2026-10-27; see the
[final release report](learning-os-v1-offline-release.md). No real provider,
credential, live authorization or real learner migration is enabled.

## Implemented boundary

`learning_os/ingestion/grounding.py` stores a content-addressed annotation draft,
exact human approval and a separate monotonic owned-context closure proof in
the existing learner SQLite store. The explicit v4→v5 extension for new profiles
creates these tables transactionally; opening existing v4 does not upgrade it.
Interrupted migration, rollback, existing rows and schema corruption remain
covered by the existing migration tests. No historical file is migrated.

Annotations reference only public statement/reading spans from approved and
review-closed exercise packages with matching trusted domain/version. Each
manifest binds original source/package versions, span/extractor/page hashes,
locators and the deterministic grounding verifier hash. Private solutions,
arbitrary equivalence fields, other domains and model-authored lineage are
refused. Original evidence and exercise manifests are never rewritten.

The native menu's separate source-comparison action opens an owned Edge editor,
then destroys it and opens a distinct owned review. The owner confirms anchors
and lineage for the exact displayed hash. Approval alone never expands reading:
server revocation and actual complete-context destruction must both succeed.
Statement delivery is recorded before originals are returned. Private editors
and original-page previews cannot reopen sources of an active closed attempt,
including a known same-challenge alias. Missing/uncertain closure fails closed.

Accepted comparisons appear only in the authorized source view, with originals,
anchors, locators, derived claim and computed support clearly separated.
Source closure hides all these layers. Actual request bytes contain neither
the comparison nor source material. An annotation never writes mastery.

Independence is a human judgment with an explicit reason; distinct filenames or
hashes alone do not establish it. Known same-hash copies/derivative lineage,
unknown lineage, one source and prose agreement cannot become automatic common
support. The bounded polynomial-equation checker does not execute code, infer
physical meaning or map arbitrary notation. Unsupported forms remain unverified.
Contradictions remain visible. Support is not world truth or learner competence.

## Focused execution evidence

- 72 Python tests: grounding, immutable review, exposure, source closure,
  migration/rollback, workspace, desktop and existing library integration;
  zero failures/errors/skips, ResourceWarnings treated as errors.
- 17 workspace/surface tests after the read-only next-step projection change.
- 42 retry/catalog/activation tests: zero failures/errors/skips with Windows
  Restart Manager access. The initial restricted invocation failed only its
  existing file-owner probe with `resource_owner_probe_failed`; no assertion
  or production code was changed to suppress this failure.
- `learning-os-v1-reviewed-grounding-complete-focused.json`: 4 actual owned
  Edge scenarios, 171 checks, zero failures/errors/skips, 72.982 seconds.
  Includes actual pinned Hermes/local HTTPS H1, absent source/comparison in
  serialized requests, restart, private-access refusal and assisted correction.
- The H1→Continue→correction scenario records exactly one mock generation.
  The new workspace commits retry through the same deterministic harness,
  using the persisted diagnosis and assistance level. Legacy paths are kept.
- Hermes HEAD is `eb8d21f482142c236550762ebdb5df4004c39696`.
- Historical journal hashes remain `6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7`,
  `c31bcbbc25121ec17657677824a7ea0e1b7709b1363f3bbd60e31efb3137d8e1`
  and `1b4905d5a8c61652e99bf09a798547e5aeca2f1ef6e6b1ce8149ab79ffcea29b`.

These overlapping focused groups are not summed into a fictitious unique total.
The complete prior 957/1,149 mandatory inventory plus all new suites still must
execute on one final source/dependency snapshot. Diagnostic JSON cannot activate
the app. No release has been issued; actual live transport remains disabled.

## Eventual human UAT after release certification

1. Use a new, explicitly confirmed offline profile; do not adopt/migrate old data.
2. Import/review selected trusted local pages through the private source flow.
3. From the profile menu choose **Revisar relações entre fontes** and select an
   eligible exercise. A paused closed exercise must remain unavailable here.
4. Select approved public spans, enter exact contained anchors, choose relations
   and modalities, and write a derived claim. Leave lineage unknown unless you
   can justify a human independence/derivation judgment.
5. Prepare the pending annotation; inspect the separate review of the exact hash,
   originals, anchors, source locators, lineage and derived assessment. Approve
   deliberately. No attempt is started by either window.
6. Resume the exercise by reading. Confirm separate originals and synthesis;
   close the source and verify the comparison disappears with the old context.
7. Submit, inspect the authorized H1 if applicable, Continue and correct. The
   existing assistance/exposure restrictions still apply; no extra model call
   is needed for the already-authorized canonical retry.

Do not infer independent evidence after viewing an answer-containing page.
The exposure record is preserved rather than reconciled away. Review scheduling,
new eligible evidence and full release acceptance remain active V1 work.
