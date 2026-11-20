-- S-73: a remediation is a derived microlesson bound to one study session and
-- one confirmed gap. It is open until the retest fills the derived target's
-- closed_production slot; the gap's own history lives in gap_events and is
-- never rewritten here.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS remediations (
        remediation_id       TEXT PRIMARY KEY,
        skill                TEXT NOT NULL,
        diagnosis            TEXT NOT NULL,
        from_target_id       TEXT NOT NULL,
        derived_json         TEXT NOT NULL,
        gap_attempt_ids_json TEXT NOT NULL,
        session_id           TEXT NOT NULL,
        status               TEXT NOT NULL CHECK (status IN ('open', 'passed', 'abandoned')),
        opened_at            TEXT NOT NULL,
        closed_at            TEXT
      );
      CREATE INDEX IF NOT EXISTS remediations_by_session ON remediations (session_id);
      CREATE INDEX IF NOT EXISTS remediations_by_skill ON remediations (skill, status);
