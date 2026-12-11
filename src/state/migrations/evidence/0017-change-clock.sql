-- S-163 — change clock for the evidence database (ADR-018 §1).
--
-- One row holds a counter that every write in this database advances by one.
-- Sync (S-164) compares the counter with the base clock of the last transfer
-- instead of comparing file bytes. The clock has no triggers of its own, so
-- writing it does not advance it. A table added by a later migration must
-- create its three `clock_<table>_{ins,upd,del}` triggers: the S-163 test
-- (`tablesWithoutClock`) fails otherwise.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS change_clock (
        counter INTEGER NOT NULL
      );

      INSERT INTO change_clock (counter)
      SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM change_clock);

      CREATE TRIGGER IF NOT EXISTS clock_sources_ins
      AFTER INSERT ON sources
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_sources_upd
      AFTER UPDATE ON sources
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_sources_del
      AFTER DELETE ON sources
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_evidence_ins
      AFTER INSERT ON evidence
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_evidence_upd
      AFTER UPDATE ON evidence
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_evidence_del
      AFTER DELETE ON evidence
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_claims_ins
      AFTER INSERT ON claims
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_claims_upd
      AFTER UPDATE ON claims
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_claims_del
      AFTER DELETE ON claims
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_claim_evidence_ins
      AFTER INSERT ON claim_evidence
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_claim_evidence_upd
      AFTER UPDATE ON claim_evidence
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_claim_evidence_del
      AFTER DELETE ON claim_evidence
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_assets_ins
      AFTER INSERT ON assets
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_assets_upd
      AFTER UPDATE ON assets
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_assets_del
      AFTER DELETE ON assets
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_proposals_ins
      AFTER INSERT ON proposals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_proposals_upd
      AFTER UPDATE ON proposals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_proposals_del
      AFTER DELETE ON proposals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_syntheses_ins
      AFTER INSERT ON syntheses
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_syntheses_upd
      AFTER UPDATE ON syntheses
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_syntheses_del
      AFTER DELETE ON syntheses
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_synthesis_statements_ins
      AFTER INSERT ON synthesis_statements
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_synthesis_statements_upd
      AFTER UPDATE ON synthesis_statements
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_synthesis_statements_del
      AFTER DELETE ON synthesis_statements
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_video_segments_ins
      AFTER INSERT ON video_segments
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_video_segments_upd
      AFTER UPDATE ON video_segments
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_video_segments_del
      AFTER DELETE ON video_segments
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_banks_ins
      AFTER INSERT ON question_banks
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_banks_upd
      AFTER UPDATE ON question_banks
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_banks_del
      AFTER DELETE ON question_banks
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_questions_ins
      AFTER INSERT ON questions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_questions_upd
      AFTER UPDATE ON questions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_questions_del
      AFTER DELETE ON questions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_keys_ins
      AFTER INSERT ON question_keys
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_keys_upd
      AFTER UPDATE ON question_keys
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_keys_del
      AFTER DELETE ON question_keys
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_figures_ins
      AFTER INSERT ON question_figures
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_figures_upd
      AFTER UPDATE ON question_figures
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_question_figures_del
      AFTER DELETE ON question_figures
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_profiles_ins
      AFTER INSERT ON exam_profiles
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_profiles_upd
      AFTER UPDATE ON exam_profiles
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_profiles_del
      AFTER DELETE ON exam_profiles
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_bank_builds_ins
      AFTER INSERT ON bank_builds
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_bank_builds_upd
      AFTER UPDATE ON bank_builds
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_bank_builds_del
      AFTER DELETE ON bank_builds
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_stimulus_approvals_ins
      AFTER INSERT ON stimulus_approvals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_stimulus_approvals_upd
      AFTER UPDATE ON stimulus_approvals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_stimulus_approvals_del
      AFTER DELETE ON stimulus_approvals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_source_chapters_ins
      AFTER INSERT ON source_chapters
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_source_chapters_upd
      AFTER UPDATE ON source_chapters
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_source_chapters_del
      AFTER DELETE ON source_chapters
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_reading_items_ins
      AFTER INSERT ON reading_items
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_reading_items_upd
      AFTER UPDATE ON reading_items
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_reading_items_del
      AFTER DELETE ON reading_items
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_rules_ins
      AFTER INSERT ON exam_rules
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_rules_upd
      AFTER UPDATE ON exam_rules
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_rules_del
      AFTER DELETE ON exam_rules
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_source_candidates_ins
      AFTER INSERT ON source_candidates
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_source_candidates_upd
      AFTER UPDATE ON source_candidates
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_source_candidates_del
      AFTER DELETE ON source_candidates
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_segments_ins
      AFTER INSERT ON listening_segments
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_segments_upd
      AFTER UPDATE ON listening_segments
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_segments_del
      AFTER DELETE ON listening_segments
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_items_ins
      AFTER INSERT ON listening_items
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_items_upd
      AFTER UPDATE ON listening_items
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_items_del
      AFTER DELETE ON listening_items
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_keys_ins
      AFTER INSERT ON listening_keys
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_keys_upd
      AFTER UPDATE ON listening_keys
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_listening_keys_del
      AFTER DELETE ON listening_keys
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_evidence_migrations_ins
      AFTER INSERT ON evidence_migrations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_evidence_migrations_upd
      AFTER UPDATE ON evidence_migrations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_evidence_migrations_del
      AFTER DELETE ON evidence_migrations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;
