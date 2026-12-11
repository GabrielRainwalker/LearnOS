-- S-158 — Escuta: a real segment of a talk, its transcript as a source, and the
-- items and keys the harness verifies (ADR-017 §4).
--
-- The transcript itself is an ordinary `sources`/`evidence` pair whose block
-- locators are time intervals (`00:45–00:52`), so `visibilityForPhase` hides it
-- exactly as it hides a book (invariant 3). The audio link is the stimulus and
-- stays available during the attempt, as figures do (ADR-014).
--
-- Items keep what the learner sees; the answer and the supporting quote live
-- only in `listening_keys`, never in an item, a target or the model context
-- (ADR-016 §3).

CREATE TABLE IF NOT EXISTS listening_segments (
  segment_id           TEXT PRIMARY KEY,
  lang                 TEXT NOT NULL,
  url                  TEXT NOT NULL,
  start_s              INTEGER NOT NULL,
  end_s                INTEGER NOT NULL,
  title                TEXT NOT NULL,
  level                TEXT,
  transcript_source_id TEXT NOT NULL,
  created_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS listening_segments_by_lang ON listening_segments (lang);

CREATE TABLE IF NOT EXISTS listening_items (
  item_id      TEXT PRIMARY KEY,
  segment_id   TEXT NOT NULL,
  prompt       TEXT NOT NULL,
  options_json TEXT
);
CREATE INDEX IF NOT EXISTS listening_items_by_segment ON listening_items (segment_id);

CREATE TABLE IF NOT EXISTS listening_keys (
  item_id  TEXT PRIMARY KEY,
  key_json TEXT NOT NULL,
  quote    TEXT NOT NULL
);
