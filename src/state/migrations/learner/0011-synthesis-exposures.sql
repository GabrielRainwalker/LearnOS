-- S-90: every read of an approved synthesis records which version the study
-- session was exposed to. The rows are append-only, so approving a newer
-- version never rewrites what a past attempt already saw. Additive and
-- idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS synthesis_exposures (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id   TEXT NOT NULL,
        synthesis_id TEXT NOT NULL,
        version      INTEGER NOT NULL,
        at           TEXT NOT NULL,
        via          TEXT NOT NULL CHECK (via IN ('tool','command'))
      );
      CREATE INDEX IF NOT EXISTS synthesis_exposures_by_session ON synthesis_exposures (session_id);

      CREATE TRIGGER IF NOT EXISTS synthesis_exposures_no_update
      BEFORE UPDATE ON synthesis_exposures
      BEGIN
        SELECT RAISE(ABORT, 'synthesis_exposures is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS synthesis_exposures_no_delete
      BEFORE DELETE ON synthesis_exposures
      BEGIN
        SELECT RAISE(ABORT, 'synthesis_exposures is append-only');
      END;
