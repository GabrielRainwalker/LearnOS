-- S-157: one optional video suggestion per closed attempt. The row records the
-- learner's choice (`suggested` → `watched` / `dismissed`) and is an exposure,
-- never a slot: nothing here can fill mastery or count as a retrieval.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS video_suggestions (
        id         TEXT PRIMARY KEY,
        target_id  TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        url        TEXT NOT NULL,
        start_s    INTEGER NOT NULL,
        end_s      INTEGER NOT NULL,
        title      TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'suggested'
                   CHECK (status IN ('suggested', 'watched', 'dismissed')),
        created_at TEXT NOT NULL,
        decided_at TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS video_suggestions_by_attempt ON video_suggestions (attempt_id);
      CREATE INDEX IF NOT EXISTS video_suggestions_by_target ON video_suggestions (target_id);
