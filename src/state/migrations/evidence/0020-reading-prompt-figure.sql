-- S-204 — the reading item's prompt figure gets its own column.
--
-- S-196 stored `promptFigure` inside the free-text `origin` column as
-- `ai\u001f<assetId>` so an existing evidence database needed no migration.
-- That encoding is replaced by `prompt_figure`: nullable, because most items
-- name no figure. `ALTER TABLE` keeps the S-163 clock triggers on
-- `reading_items` (clock_reading_items_ins/upd/del) untouched: the table is
-- not recreated.
--
-- The update moves the rows S-196 wrote: the part after the unit separator
-- (char(31)) becomes `prompt_figure`, the part before it stays `origin`.
-- `instr` returns 0 when there is no separator, so plain origins are left
-- alone.

ALTER TABLE reading_items ADD COLUMN prompt_figure TEXT;

UPDATE reading_items
   SET prompt_figure = substr(origin, instr(origin, char(31)) + 1),
       origin = substr(origin, 1, instr(origin, char(31)) - 1)
 WHERE instr(origin, char(31)) > 0;
