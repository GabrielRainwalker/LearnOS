-- Evidence version 9 (S-125): exam profiles (the edital) and their banks.
--
-- A profile records the official format of one exam: the sections with their
-- kind and number of questions, the total time, the number of options, the
-- knowledge objects and the scoring notes. The whole profile is one JSON
-- payload; the store validates the shape before writing it.
--
-- A bank may belong to one profile. The evidence database does not enable
-- PRAGMA foreign_keys, so the store checks the profile before linking and
-- `linkBank` refuses a profile or a bank that does not exist.

CREATE TABLE IF NOT EXISTS exam_profiles (
  profile_id   TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

ALTER TABLE question_banks ADD COLUMN profile_id TEXT;

CREATE INDEX IF NOT EXISTS question_banks_by_profile ON question_banks (profile_id);
