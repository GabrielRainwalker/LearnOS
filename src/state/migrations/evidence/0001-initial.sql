-- Initial evidence schema, shipped inline as `SCHEMA` in v2.0.0.
-- `IF NOT EXISTS` keeps this migration a no-op on an evidence.sqlite that already exists.

CREATE TABLE IF NOT EXISTS sources (
  source_id      TEXT PRIMARY KEY,
  hash           TEXT NOT NULL,
  role           TEXT NOT NULL,
  authority      INTEGER NOT NULL,
  lineage        TEXT NOT NULL,
  lineage_reason TEXT
);

CREATE TABLE IF NOT EXISTS evidence (
  source_id             TEXT NOT NULL,
  block_id              TEXT NOT NULL,
  locator               TEXT NOT NULL,
  verbatim              TEXT NOT NULL,
  extraction_confidence TEXT NOT NULL,
  PRIMARY KEY (source_id, block_id)
);

CREATE TABLE IF NOT EXISTS claims (
  claim_id         TEXT PRIMARY KEY,
  normalized_text  TEXT NOT NULL,
  support_status   TEXT NOT NULL,
  support_strength TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS claim_evidence (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id   TEXT NOT NULL,
  source_id  TEXT NOT NULL,
  block_id   TEXT NOT NULL,
  relation   TEXT NOT NULL,
  anchor     TEXT NOT NULL,
  author     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS claim_evidence_by_claim ON claim_evidence (claim_id);
