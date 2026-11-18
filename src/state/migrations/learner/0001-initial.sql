-- Initial learner schema, shipped as migration 1 in v2.0.0.

      CREATE TABLE IF NOT EXISTS exercises (
        session_id       TEXT PRIMARY KEY,
        target_json      TEXT NOT NULL,
        phase            TEXT NOT NULL,
        source_visibility TEXT NOT NULL,
        hint_level       TEXT NOT NULL,
        last_diagnosis   TEXT,
        rejection_streak INTEGER NOT NULL,
        updated_at       TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attempts (
        attempt_id        TEXT PRIMARY KEY,
        session_id        TEXT NOT NULL,
        production        TEXT NOT NULL,
        values_json       TEXT NOT NULL,
        source_visibility TEXT NOT NULL,
        hint_level        TEXT NOT NULL,
        verification_json TEXT,
        diagnosis         TEXT,
        created_at        TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS attempts_by_session ON attempts (session_id);

      CREATE TABLE IF NOT EXISTS slots (
        session_id TEXT NOT NULL,
        slot       TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        filled_at  TEXT NOT NULL,
        PRIMARY KEY (session_id, slot)
      );

      CREATE TABLE IF NOT EXISTS violations (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        code       TEXT NOT NULL,
        detail     TEXT NOT NULL,
        at         TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS violations_by_session ON violations (session_id);

      CREATE TABLE IF NOT EXISTS schedule (
        target_id  TEXT PRIMARY KEY,
        question   TEXT NOT NULL,
        due_at     TEXT NOT NULL,
        retrievals INTEGER NOT NULL,
        archived   INTEGER NOT NULL
      );
