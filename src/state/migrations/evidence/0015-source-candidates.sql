-- Evidence version 15 (S-155): sources the AI found or suggested, waiting for
-- the learner's decision.
--
-- A candidate is not a source: it carries only the metadata the finder returned
-- (title, author, locator and URL) and the subject it was found for. Nothing is
-- downloaded before approval and no evidence block is written here. The unique
-- indexes keep the same result from being proposed twice for one subject; a
-- rejected row stays, so a later find cannot bring it back (ADR-017 §1).
--
-- `mode` records how the row was found (`suggest` on the helper model or
-- `search` through the provider's native web search). `profile_id` is the exam
-- profile the subject belongs to, when the learner named one.

CREATE TABLE IF NOT EXISTS source_candidates (
  candidate_id TEXT PRIMARY KEY,
  subject      TEXT NOT NULL,
  profile_id   TEXT,
  mode         TEXT NOT NULL CHECK (mode IN ('suggest', 'search')),
  title        TEXT NOT NULL,
  author       TEXT,
  locator      TEXT,
  url          TEXT,
  status       TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected')),
  created_at   TEXT NOT NULL,
  decided_at   TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS source_candidates_by_subject_url
  ON source_candidates (subject, url);

CREATE UNIQUE INDEX IF NOT EXISTS source_candidates_by_subject_title_author
  ON source_candidates (subject, title, author);

CREATE INDEX IF NOT EXISTS source_candidates_by_subject_status
  ON source_candidates (subject, status);
