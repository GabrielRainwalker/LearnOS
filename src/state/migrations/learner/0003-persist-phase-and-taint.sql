-- S-14: the "item corrected under a hint" taint and an open retrieval
-- sitting must survive a restart; each attempt records the phase and the
-- item it was produced on. Rows written before this migration fall back to
-- false / null / `ClosedAttempt` / the exercise's target item in `load`.

      ALTER TABLE exercises ADD COLUMN item_tainted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE exercises ADD COLUMN retrieval_session_id TEXT;
      ALTER TABLE attempts ADD COLUMN phase TEXT;
      ALTER TABLE attempts ADD COLUMN item_id TEXT;
