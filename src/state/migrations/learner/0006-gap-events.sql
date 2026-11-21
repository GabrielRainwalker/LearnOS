-- S-72: every opening and closing of a confirmed gap is an append-only event,
-- with the attempts that support it. Closing belongs to S-73/S-74; nothing here
-- updates or deletes a row.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS gap_events (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        at               TEXT NOT NULL,
        kind             TEXT NOT NULL,
        skill            TEXT NOT NULL,
        diagnosis        TEXT NOT NULL,
        reason           TEXT NOT NULL,
        attempt_ids_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS gap_events_by_skill ON gap_events (skill, diagnosis);

      CREATE TRIGGER IF NOT EXISTS gap_events_no_update
      BEFORE UPDATE ON gap_events
      BEGIN
        SELECT RAISE(ABORT, 'gap_events is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS gap_events_no_delete
      BEFORE DELETE ON gap_events
      BEGIN
        SELECT RAISE(ABORT, 'gap_events is append-only');
      END;
