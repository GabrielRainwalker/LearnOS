-- Evidence version 6 (S-100): a video segment is evidence.
-- It keeps only the link, the interval and where it came from: the URL, a
-- start and an end in whole seconds, a title, the provenance (who published it
-- and where it was found) and the target ids it is attached to. Nothing is
-- downloaded, embedded or transcribed, so no media, transcript or frame is
-- stored here. `target_ids_json` is JSON text because the evidence database
-- does not enable PRAGMA foreign_keys; the store checks the ids against the
-- catalog set before writing.
--
-- The URL must be https, and the interval is half-open: start >= 0 and
-- end > start, the same rule the store enforces.

CREATE TABLE IF NOT EXISTS video_segments (
  segment_id      TEXT PRIMARY KEY,
  url             TEXT NOT NULL,
  start_sec       INTEGER NOT NULL CHECK (start_sec >= 0),
  end_sec         INTEGER NOT NULL CHECK (end_sec > start_sec),
  title           TEXT NOT NULL,
  provenance      TEXT NOT NULL,
  target_ids_json TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
