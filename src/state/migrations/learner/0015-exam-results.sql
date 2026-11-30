-- S-119: every submitted simulation leaves one durable row. The score, the
-- per-question outcome and the rendered report live here, never in the
-- transcript (invariant 6). Items store the learner's answer and an outcome,
-- never the bank key, so a history listing cannot leak an expected answer.

      CREATE TABLE IF NOT EXISTS exam_results (
        exam_id            TEXT PRIMARY KEY,
        bank_id            TEXT NOT NULL,
        profile_id         TEXT,
        started_at         TEXT NOT NULL,
        submitted_at       TEXT NOT NULL,
        minutes            REAL NOT NULL,
        n                  INTEGER NOT NULL,
        skills_filter_json TEXT,
        correct            INTEGER NOT NULL,
        total              INTEGER NOT NULL,
        pending            INTEGER NOT NULL,
        items_json         TEXT NOT NULL,
        report_text        TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        updated_at         TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS exam_results_by_submission
        ON exam_results (submitted_at DESC);

      CREATE INDEX IF NOT EXISTS exam_results_by_bank
        ON exam_results (bank_id, submitted_at DESC);
