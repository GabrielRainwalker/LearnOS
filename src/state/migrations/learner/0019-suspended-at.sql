-- S-231 — an exercise suspended after 12 h without activity records when it
-- was suspended, and a diagnostic attempt produced after resuming carries the
-- resumed-after-pause mark on the attempt. Additive, keeping the S-163 clock
-- triggers on exercises and attempts intact.

      ALTER TABLE exercises ADD COLUMN suspended_at TEXT;
      ALTER TABLE attempts ADD COLUMN resumed_after_pause INTEGER;
