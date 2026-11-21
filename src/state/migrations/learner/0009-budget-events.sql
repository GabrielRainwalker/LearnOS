-- S-80: the budget audit log. A refusal, an 80 % warning and a limit change
-- are appended once each; nothing updates or deletes a row. `/budget` reads it
-- for the last refusal; the learner sees the same refusal in the widget.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS budget_events (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        at        TEXT NOT NULL,
        kind      TEXT NOT NULL CHECK (kind IN ('refused','warned','limits_changed')),
        period    TEXT,
        spent_usd REAL,
        limit_usd REAL,
        detail    TEXT
      );
      CREATE INDEX IF NOT EXISTS budget_events_by_at ON budget_events (at);

      CREATE TRIGGER IF NOT EXISTS budget_events_no_update
      BEFORE UPDATE ON budget_events
      BEGIN
        SELECT RAISE(ABORT, 'budget_events is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS budget_events_no_delete
      BEFORE DELETE ON budget_events
      BEGIN
        SELECT RAISE(ABORT, 'budget_events is append-only');
      END;
