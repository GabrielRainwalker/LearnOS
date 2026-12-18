-- S-244 — reading plans per learner (ADR-022 §2).
--
-- One active plan per source and chapter; every accepted proposal supersedes
-- the previous one, and a refused proposal keeps its reasons while the active
-- plan stays. Change-clock triggers advance the learner database clock like
-- every learner table (S-163).

CREATE TABLE IF NOT EXISTS reading_plans (
  source_id    TEXT NOT NULL,
  chapter_ord  INTEGER NOT NULL,
  version      INTEGER NOT NULL,
  origin       TEXT NOT NULL CHECK (origin IN ('auto', 'tutor')),
  blocks_json  TEXT NOT NULL,
  reason       TEXT,
  status       TEXT NOT NULL CHECK (status IN ('active', 'refused', 'superseded')),
  refusal_json TEXT,
  read_through_page INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (source_id, chapter_ord, version)
);

CREATE INDEX IF NOT EXISTS reading_plans_by_chapter
  ON reading_plans (source_id, chapter_ord, status, version);

CREATE TRIGGER IF NOT EXISTS clock_reading_plans_ins
AFTER INSERT ON reading_plans
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;

CREATE TRIGGER IF NOT EXISTS clock_reading_plans_upd
AFTER UPDATE ON reading_plans
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;

CREATE TRIGGER IF NOT EXISTS clock_reading_plans_del
AFTER DELETE ON reading_plans
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;
