-- Evidence version 14 (S-152): exam rules with their origin.
--
-- An exam profile (S-125) may carry rules beyond "4 or 5 options": question
-- kinds, options per question, a wrong-answer penalty, section weights and
-- eliminatory minimums. Each rule records where it came from (`edital` with the
-- quoted item, `past_exam` with the exam ids or `learner`) and whether the
-- learner confirmed it.
--
-- Only a confirmed rule reaches scoring (src/core/exam.ts). A proposal always
-- starts as `draft`; confirming promotes it and stamps `confirmed_at`. One rule
-- per key and profile: a re-proposal replaces the value and drops the previous
-- confirmation, because a changed rule must be confirmed again.

CREATE TABLE IF NOT EXISTS exam_rules (
  profile_id   TEXT NOT NULL,
  rule_key     TEXT NOT NULL,
  value_json   TEXT NOT NULL,
  origin_kind  TEXT NOT NULL CHECK (origin_kind IN ('edital', 'past_exam', 'learner')),
  origin_ref   TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('draft', 'confirmed')),
  proposed_at  TEXT NOT NULL,
  confirmed_at TEXT,
  PRIMARY KEY (profile_id, rule_key)
);

CREATE INDEX IF NOT EXISTS exam_rules_by_profile ON exam_rules (profile_id, status);
