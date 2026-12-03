-- S-169 — relations between catalog targets proposed by the helper and decided
-- by the learner. Only an approved `prerequisite` joins `deps`; a proposed or
-- rejected row is never read by the harness (map, gaps, course order, review).
--
-- The quote is kept only when it is verbatim text of an imported source; the
-- locator is the JSON locator of the block it came from. A relation whose quote
-- did not check out keeps its justification and loses the quote (`sem citação`).
--
-- A rejected row stays in the table: the finder uses it to avoid proposing the
-- same pair again. The three clock triggers keep the S-163 change clock exact.

CREATE TABLE IF NOT EXISTS concept_relations (
  relation_id   TEXT PRIMARY KEY,
  from_target   TEXT NOT NULL,
  to_target     TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('prerequisite', 'deepening', 'application')),
  justification TEXT NOT NULL,
  quote         TEXT,
  locator_json  TEXT,
  source_id     TEXT,
  status        TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'rejected')),
  created_at    TEXT NOT NULL,
  decided_at    TEXT
);

CREATE INDEX IF NOT EXISTS concept_relations_by_status
  ON concept_relations (status, created_at);

CREATE INDEX IF NOT EXISTS concept_relations_by_pair
  ON concept_relations (from_target, to_target);

CREATE TRIGGER IF NOT EXISTS clock_concept_relations_ins
AFTER INSERT ON concept_relations
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;

CREATE TRIGGER IF NOT EXISTS clock_concept_relations_upd
AFTER UPDATE ON concept_relations
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;

CREATE TRIGGER IF NOT EXISTS clock_concept_relations_del
AFTER DELETE ON concept_relations
BEGIN
  UPDATE change_clock SET counter = counter + 1;
END;
