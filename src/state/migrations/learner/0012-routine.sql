-- S-94: the learner's weekly routine is one row (id = 1) of JSON, and each
-- exception replaces exactly one local date. The JSON shapes live in
-- src/core/routine.ts; these tables stay generic so a later schema change
-- never rewrites history. Additive and idempotent so older databases open.

      CREATE TABLE IF NOT EXISTS routine (
        id   INTEGER PRIMARY KEY CHECK (id = 1),
        json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routine_exceptions (
        date TEXT PRIMARY KEY,
        json TEXT NOT NULL
      );
