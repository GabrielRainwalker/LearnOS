-- S-102: an exercise has a mode (study, diagnostic_training, exam_simulation),
-- an exam deadline and a submission time. Rows written before this migration
-- load as `study` with no deadline and no submission. Every help received in
-- diagnostic training is one append-only row: hint level and time included.

      ALTER TABLE exercises ADD COLUMN mode TEXT NOT NULL DEFAULT 'study';
      ALTER TABLE exercises ADD COLUMN deadline_at TEXT;
      ALTER TABLE exercises ADD COLUMN submitted_at TEXT;

      CREATE TABLE IF NOT EXISTS help_events (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        at         TEXT NOT NULL,
        kind       TEXT NOT NULL,
        hint_level TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS help_events_by_session ON help_events (session_id);
