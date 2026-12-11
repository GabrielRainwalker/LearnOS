-- S-187 — the language of a source, so the Idiomas area lists only texts in the
-- language the learner is studying and the Biblioteca can correct what the
-- import guessed.
--
-- The column is nullable: a text with no recognizable function words (a table,
-- a formula, a list of names) has no detected language, and null means "not
-- known" rather than a default. `ALTER TABLE` keeps the S-163 clock triggers on
-- `sources` (clock_sources_ins/upd/del) untouched: the table is not recreated.

ALTER TABLE sources ADD COLUMN language TEXT;
