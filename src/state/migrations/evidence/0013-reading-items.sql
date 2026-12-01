-- Evidence version 13 (S-138): reading items generated from a chapter.
--
-- An item belongs to one source and one chapter, is grouped by category
-- (`reconhecer`, `aplicar`, `relacionar`) and carries the prompt the learner
-- sees, its options, the key the deterministic verifier checks and the source
-- citations it rests on (ADR-016). The key never leaves the evidence database
-- through a catalog, a target or a tutor-facing payload.
--
-- `status` is `active` or `retired`: an item with an upheld contest is retired
-- and never drawn again, but its row and citations stay for the audit trail.

CREATE TABLE IF NOT EXISTS reading_items (
  item_id        TEXT PRIMARY KEY,
  source_id      TEXT NOT NULL,
  chapter_ord    INTEGER NOT NULL CHECK (chapter_ord >= 1),
  kind           TEXT NOT NULL CHECK (kind IN ('multiple_choice', 'true_false', 'short', 'numeric')),
  category       TEXT NOT NULL CHECK (category IN ('reconhecer', 'aplicar', 'relacionar')),
  prompt         TEXT NOT NULL,
  options_json   TEXT,
  key_json       TEXT NOT NULL,
  citations_json TEXT NOT NULL,
  origin         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('active', 'retired')),
  created_at     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS reading_items_by_pool
  ON reading_items (source_id, chapter_ord, category, status);
