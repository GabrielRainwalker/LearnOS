-- S-33: each attempt records the exposure it met at production and the
-- retrieval sitting it answers. Both are nullable: rows written before this
-- migration keep the legacy inference from earlier attempts' hints. Rows
-- read NULL load with the field absent.

      ALTER TABLE attempts ADD COLUMN item_tainted_at_production INTEGER;
      ALTER TABLE attempts ADD COLUMN retrieval_session_id TEXT;
