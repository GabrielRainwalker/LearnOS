-- Evidence version 7 (S-103): question banks, their questions and the key apart.
--
-- A bank is official or AI-generated and carries the board, the year and the
-- notice (edital) it came from. A question keeps its statement, its options or
-- its rubric, and the skills it exercises; the answer key lives in
-- `question_keys`, a separate table only `verifyAnswer` reads. No key reaches a
-- bank listing, a tool result or the model context.
--
-- `question_id` is the primary key of `questions`, so one question belongs to
-- exactly one bank and an official simulation cannot silently mix a generated
-- question into itself. `options_json` and `skills_json` are JSON text; the
-- evidence database does not enable PRAGMA foreign_keys, so the store checks
-- the bank before writing.

CREATE TABLE IF NOT EXISTS question_banks (
  bank_id     TEXT PRIMARY KEY,
  origin      TEXT NOT NULL CHECK (origin IN ('official', 'ai_generated')),
  board       TEXT,
  year        INTEGER,
  notice_json TEXT
);

CREATE TABLE IF NOT EXISTS questions (
  question_id  TEXT PRIMARY KEY,
  bank_id      TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('multiple_choice', 'short_answer', 'discursive')),
  statement    TEXT NOT NULL,
  options_json TEXT,
  rubric_id    TEXT,
  skills_json  TEXT
);

CREATE INDEX IF NOT EXISTS questions_by_bank ON questions (bank_id);

CREATE TABLE IF NOT EXISTS question_keys (
  question_id TEXT PRIMARY KEY,
  key         TEXT NOT NULL
);
