-- S-106: investigations (PBL). An investigation is its own small session:
--   formulate -> first_solution -> critique -> revision -> evaluation -> closed.
-- The learner's first solution is one immutable row, and only after it exists
-- may the tutor criticise. The evaluation has exactly four outcomes; a closed
-- investigation may legitimately have no outcome (abandoned before evaluation).
--
-- Entries are append-only like gap_events and rubric_feedback: the triggers
-- refuse every UPDATE and DELETE, so a revision is a new row and earlier
-- solutions and critiques never change. Refused tutor turns are recorded in
-- investigation_refusals, the investigation analogue of `violations`.

      CREATE TABLE IF NOT EXISTS investigations (
        id         TEXT PRIMARY KEY,
        question   TEXT NOT NULL,
        phase      TEXT NOT NULL CHECK (phase IN ('formulate','first_solution','critique','revision','evaluation','closed')),
        outcome    TEXT CHECK (outcome IS NULL OR outcome IN ('sustentada','promissora','refutada','inconclusiva')),
        created_at TEXT NOT NULL,
        closed_at  TEXT
      );

      CREATE TABLE IF NOT EXISTS investigation_entries (
        investigation_id TEXT NOT NULL,
        position         INTEGER NOT NULL,
        kind             TEXT NOT NULL CHECK (kind IN ('question','first_solution','critique','revision','evaluation')),
        author           TEXT NOT NULL CHECK (author IN ('learner','tutor')),
        text             TEXT NOT NULL,
        at               TEXT NOT NULL,
        PRIMARY KEY (investigation_id, position)
      );
      CREATE INDEX IF NOT EXISTS investigation_entries_by_investigation
        ON investigation_entries (investigation_id, position);

      CREATE TRIGGER IF NOT EXISTS investigation_entries_no_update
      BEFORE UPDATE ON investigation_entries
      BEGIN
        SELECT RAISE(ABORT, 'investigation_entries is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS investigation_entries_no_delete
      BEFORE DELETE ON investigation_entries
      BEGIN
        SELECT RAISE(ABORT, 'investigation_entries is append-only');
      END;

      CREATE TABLE IF NOT EXISTS investigation_refusals (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        investigation_id TEXT NOT NULL,
        action           TEXT NOT NULL,
        reason           TEXT NOT NULL,
        at               TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS investigation_refusals_by_investigation
        ON investigation_refusals (investigation_id);
