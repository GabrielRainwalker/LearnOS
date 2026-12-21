-- S-248 — selective retention: the learner keeps at most a few questions per
-- chapter, each with a pointer into the cited block (ADR-023).
--
-- A pick is proposed by the tutor at the chapter's closing step and becomes
-- `confirmed` or `declined` when the learner decides. A repair pick may be
-- retired when the recurring pattern recovers. Change-clock triggers advance
-- the learner database clock like every learner table (S-163).

CREATE TABLE IF NOT EXISTS retention_picks (
  source_id    TEXT NOT NULL,
  chapter_ord  INTEGER NOT NULL,
  target_id    TEXT NOT NULL,
  item_id      TEXT NOT NULL,
  pointer_page INTEGER NOT NULL,
  pointer_line TEXT NOT NULL CHECK (length(pointer_line) <= 120),
  reason       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('central', 'prerequisite', 'repair')),
  status       TEXT NOT NULL CHECK (status IN ('proposed', 'confirmed', 'declined', 'retired')),
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  PRIMARY KEY (source_id, chapter_ord, item_id)
);

CREATE INDEX IF NOT EXISTS retention_picks_by_target
  ON retention_picks (target_id, status);

CREATE INDEX IF NOT EXISTS retention_picks_by_chapter
  ON retention_picks (source_id, chapter_ord, status);

CREATE TRIGGER IF NOT EXISTS clock_retention_picks_ins
AFTER INSERT ON retention_picks
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;

CREATE TRIGGER IF NOT EXISTS clock_retention_picks_upd
AFTER UPDATE ON retention_picks
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;

CREATE TRIGGER IF NOT EXISTS clock_retention_picks_del
AFTER DELETE ON retention_picks
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;
