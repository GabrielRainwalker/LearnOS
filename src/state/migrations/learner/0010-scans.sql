-- S-91: scan attachments stored in the profile. The file itself lives in
-- <perfil>/scans/; this table only records its identity (sha256, size, type)
-- and its lifecycle: stored → transcribed → confirmed (or discarded). A
-- confirmed row is evidence of what the learner wrote: it never changes.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS scans (
        scan_id        TEXT PRIMARY KEY,
        session_id     TEXT NOT NULL,
        file           TEXT NOT NULL,
        sha256         TEXT NOT NULL,
        bytes          INTEGER NOT NULL,
        mime           TEXT NOT NULL,
        original_name  TEXT NOT NULL,
        status         TEXT NOT NULL CHECK (status IN ('stored','transcribed','confirmed','discarded')),
        transcription  TEXT,
        confirmed_text TEXT,
        created_at     TEXT NOT NULL,
        confirmed_at   TEXT
      );
      CREATE INDEX IF NOT EXISTS scans_by_session ON scans (session_id);

      CREATE TRIGGER IF NOT EXISTS scans_confirmed_no_update
      BEFORE UPDATE ON scans
      WHEN OLD.status = 'confirmed'
      BEGIN
        SELECT RAISE(ABORT, 'confirmed scans never change');
      END;

      CREATE TRIGGER IF NOT EXISTS scans_confirmed_no_delete
      BEFORE DELETE ON scans
      WHEN OLD.status = 'confirmed'
      BEGIN
        SELECT RAISE(ABORT, 'confirmed scans never change');
      END;
