-- Evidence version 2 (S-59): PDF import metadata.
-- All four columns are nullable; `origin` is the original file name.
-- `pages` is the page count of the source, not a claim about its content.

ALTER TABLE sources ADD COLUMN title TEXT;
ALTER TABLE sources ADD COLUMN edition TEXT;
ALTER TABLE sources ADD COLUMN pages INTEGER;
ALTER TABLE sources ADD COLUMN origin TEXT;
