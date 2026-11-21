-- Evidence version 4 (S-84): import classification proposals.
-- A proposal is the extraction helper's suggestion, never a catalog entry: it
-- waits here as `pending` until the learner decides (S-85). `kind` is 'target'
-- today; the CHECK keeps a later kind from appearing silently.
-- `payload_json` is the proposed `Target`, `from_blocks_json` the cited block
-- ids and `helper_model` the `provider/id` that produced the proposal.

CREATE TABLE IF NOT EXISTS proposals (
  proposal_id      TEXT PRIMARY KEY,
  source_id        TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind = 'target'),
  payload_json     TEXT NOT NULL,
  from_blocks_json TEXT NOT NULL,
  uncertainty      TEXT NOT NULL CHECK (uncertainty IN (
    'low',
    'medium',
    'high'
  )),
  rationale        TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN (
    'pending',
    'approved',
    'rejected'
  )),
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  helper_model     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS proposals_by_source ON proposals (source_id);
CREATE INDEX IF NOT EXISTS proposals_by_status ON proposals (status);
