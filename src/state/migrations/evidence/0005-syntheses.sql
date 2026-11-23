-- Evidence version 5 (S-87): numbered, immutable synthesis versions.
-- A synthesis is a short text about one target. It is stored as versions: a
-- change is a new row, never an edit of an old one, so a version read in a past
-- attempt keeps its text and the version number it had. `UNIQUE(target_id,
-- version)` is what makes the numbering safe.
-- `status` is `draft` until the learner decides (S-89); `flagged_accepted`
-- records that the learner approved a version carrying flagged statements
-- (decision F1). `source_ids_json` is the distinct sources the statements cite.
-- The statements themselves live in `synthesis_statements`; each is a `Claim`
-- linked by `ClaimEvidence` to the real blocks, and the support status is the
-- claim's, computed by the store, never written here.

CREATE TABLE IF NOT EXISTS syntheses (
  synthesis_id     TEXT PRIMARY KEY,
  target_id        TEXT NOT NULL,
  version          INTEGER NOT NULL,
  status           TEXT NOT NULL CHECK (status IN (
    'draft',
    'approved',
    'rejected'
  )),
  source_ids_json  TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  helper_model     TEXT,
  flagged_accepted INTEGER NOT NULL DEFAULT 0 CHECK (flagged_accepted IN (0, 1)),
  UNIQUE (target_id, version)
);

CREATE TABLE IF NOT EXISTS synthesis_statements (
  synthesis_id TEXT NOT NULL,
  position     INTEGER NOT NULL,
  claim_id     TEXT NOT NULL,
  text         TEXT NOT NULL,
  PRIMARY KEY (synthesis_id, position)
);

CREATE INDEX IF NOT EXISTS synthesis_statements_by_claim ON synthesis_statements (claim_id);
