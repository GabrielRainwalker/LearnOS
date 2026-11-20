-- S-11: the live item (`currentItem`) must survive a restart. Existing rows
-- keep working: the column is nullable and `load` falls back to the target.

      ALTER TABLE exercises ADD COLUMN current_item_json TEXT;
