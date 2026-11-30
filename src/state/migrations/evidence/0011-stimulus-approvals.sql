-- Evidence version 11 (S-136): the learner's approval of a book figure as a
-- stimulus (ADR-014 §4).
--
-- A figure of the source only accompanies a closed exercise when the learner
-- approved it as a stimulus: they saw it with the source open and declared that
-- it does not give the answer away. The approval is per asset and survives a
-- restart; revoking it deletes the row. The note is the learner's reason,
-- optional and never rendered to the tutor.
--
-- The evidence database does not enable PRAGMA foreign_keys, so the store
-- checks the asset (and its ADR-009 class) before writing. An approval of a
-- deleted asset is removed with the bank that owned it.

CREATE TABLE IF NOT EXISTS stimulus_approvals (
  asset_id    TEXT PRIMARY KEY,
  approved_at TEXT NOT NULL,
  note        TEXT
);
