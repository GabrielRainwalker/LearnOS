-- Evidence version 8 (S-124): the figures a bank question needs.
--
-- A question may carry the image printed with the statement (a circuit, a
-- table, a graph or a code listing). Each row links one question to one figure
-- asset (ADR-009) with its order and its caption. The caption is statement
-- text: it can never equal the key or repeat a hidden cue (invariant 4), and
-- the import refuses it there.
--
-- The evidence database does not enable PRAGMA foreign_keys, so the store
-- verifies the question and the asset before writing the link. `ord` is the
-- display order inside the question.

CREATE TABLE IF NOT EXISTS question_figures (
  question_id TEXT NOT NULL,
  asset_id    TEXT NOT NULL,
  ord         INTEGER NOT NULL,
  caption     TEXT,
  PRIMARY KEY (question_id, asset_id)
);

CREATE INDEX IF NOT EXISTS question_figures_by_question ON question_figures (question_id, ord);
