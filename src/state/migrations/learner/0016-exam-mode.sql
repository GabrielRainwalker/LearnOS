-- S-154: a diagnostic training leaves its own result row. `mode` keeps it out
-- of the simulation averages in /progress; `gaps_json` keeps the gaps the
-- training found and the outcome of each retest. Rows written before this
-- migration are simulations with no gap.

      ALTER TABLE exam_results ADD COLUMN mode TEXT NOT NULL DEFAULT 'simulation';
      ALTER TABLE exam_results ADD COLUMN gaps_json TEXT;
