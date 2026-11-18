-- S-62: learner settings are pedagogical state and live in SQLite, not in the
-- transcript. The first key is the chosen course; the table stays generic.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
