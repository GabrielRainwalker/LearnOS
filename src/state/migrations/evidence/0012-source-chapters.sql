-- Evidence version 12 (S-137): the chapter list of a source.
--
-- A chapter is a page range of an existing source: `ord`, title, first and last
-- page, and where the list came from (`ai`, `manual` or `outline`). Nothing is
-- copied and no new PDF is written. The list is metadata, like the block
-- outline: it carries titles and page numbers, never source text.
--
-- `setChapters` replaces a whole list in one transaction, so `(source_id, ord)`
-- is the primary key and there is no stable per-chapter id.

CREATE TABLE IF NOT EXISTS source_chapters (
  source_id  TEXT NOT NULL,
  ord        INTEGER NOT NULL,
  title      TEXT NOT NULL,
  start_page INTEGER NOT NULL CHECK (start_page >= 1),
  end_page   INTEGER NOT NULL CHECK (end_page >= start_page),
  origin     TEXT NOT NULL CHECK (origin IN ('ai', 'manual', 'outline')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_id, ord)
);
