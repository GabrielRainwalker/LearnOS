-- S-78: every assistant message is one append-only ledger row, with the tokens
-- and the cost (USD) of the call. `/usage` totals it; S-80 budgets it and S-81
-- reads it. Nothing updates or deletes a row.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS model_usage (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        at                 TEXT NOT NULL,
        session_id         TEXT,
        task               TEXT NOT NULL,
        provider           TEXT NOT NULL,
        model              TEXT NOT NULL,
        input_tokens       INTEGER NOT NULL,
        output_tokens      INTEGER NOT NULL,
        cache_read_tokens  INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        cost_usd           REAL
      );
      CREATE INDEX IF NOT EXISTS model_usage_by_session ON model_usage (session_id);
      CREATE INDEX IF NOT EXISTS model_usage_by_at ON model_usage (at);

      CREATE TRIGGER IF NOT EXISTS model_usage_no_update
      BEFORE UPDATE ON model_usage
      BEGIN
        SELECT RAISE(ABORT, 'model_usage is append-only');
      END;

      CREATE TRIGGER IF NOT EXISTS model_usage_no_delete
      BEFORE DELETE ON model_usage
      BEGIN
        SELECT RAISE(ABORT, 'model_usage is append-only');
      END;
