-- Evidence version 3 (S-60): figure assets with exactly one ADR-009 class.
-- A CHECK pins the class; references (source, original asset) are enforced by
-- the store because the evidence database does not enable PRAGMA foreign_keys.
-- `claim_ids` is JSON text: an ai_generated_figure points at its claims.

CREATE TABLE IF NOT EXISTS assets (
  asset_id     TEXT PRIMARY KEY,
  figure_class TEXT NOT NULL CHECK (figure_class IN (
    'original_source_figure',
    'reconstructed_figure',
    'ai_generated_figure'
  )),
  file         TEXT NOT NULL,
  sha256       TEXT NOT NULL,
  source_id    TEXT,
  locator      TEXT,
  derived_from TEXT,
  changes      TEXT,
  brief        TEXT,
  claim_ids    TEXT
);

CREATE INDEX IF NOT EXISTS assets_by_source ON assets (source_id);
CREATE INDEX IF NOT EXISTS assets_by_derived_from ON assets (derived_from);
