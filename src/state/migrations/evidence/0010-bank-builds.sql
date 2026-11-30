-- Evidence version 10 (S-127): the resumable state of a `/bank build`.
--
-- One row per build, keyed by the bank id it will import. The row stores the
-- command arguments and the stage that runs next; the draft itself (chunks,
-- questions, keys, rubrics, skills, report) lives in the JSON file named by
-- `draft_path`, next to the exam PDF. A second identical command reads this row
-- and continues from `stage` without repeating model calls.
--
-- `stage` is one of extract, structure, keys, rubrics, skills, write, import,
-- done. The evidence database does not enable PRAGMA foreign_keys; the store
-- checks the bank whenever the build finally imports it.

CREATE TABLE IF NOT EXISTS bank_builds (
  build_id   TEXT PRIMARY KEY,
  bank_id    TEXT NOT NULL,
  args_json  TEXT NOT NULL,
  stage      TEXT NOT NULL,
  draft_path TEXT,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS bank_builds_by_bank ON bank_builds (bank_id);
