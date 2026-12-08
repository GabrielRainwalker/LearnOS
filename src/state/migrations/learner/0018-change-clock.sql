-- S-163 — change clock for the learner database (ADR-018 §1).
--
-- One row holds a counter that every write in this database advances by one.
-- Sync (S-164) compares the counter with the base clock of the last transfer
-- instead of comparing file bytes. The clock has no triggers of its own, so
-- writing it does not advance it. A table added by a later migration must
-- create its three `clock_<table>_{ins,upd,del}` triggers: the S-163 test
-- (`tablesWithoutClock`) fails otherwise.
-- Additive and idempotent so older databases open and reopen.

      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); -- legacy DBs recorded version 5 before 0005 was settings
      CREATE TABLE IF NOT EXISTS change_clock (
        counter INTEGER NOT NULL
      );

      INSERT INTO change_clock (counter)
      SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM change_clock);

      CREATE TRIGGER IF NOT EXISTS clock_exercises_ins
      AFTER INSERT ON exercises
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exercises_upd
      AFTER UPDATE ON exercises
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exercises_del
      AFTER DELETE ON exercises
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_attempts_ins
      AFTER INSERT ON attempts
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_attempts_upd
      AFTER UPDATE ON attempts
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_attempts_del
      AFTER DELETE ON attempts
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_slots_ins
      AFTER INSERT ON slots
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_slots_upd
      AFTER UPDATE ON slots
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_slots_del
      AFTER DELETE ON slots
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_violations_ins
      AFTER INSERT ON violations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_violations_upd
      AFTER UPDATE ON violations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_violations_del
      AFTER DELETE ON violations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_schedule_ins
      AFTER INSERT ON schedule
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_schedule_upd
      AFTER UPDATE ON schedule
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_schedule_del
      AFTER DELETE ON schedule
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_settings_ins
      AFTER INSERT ON settings
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_settings_upd
      AFTER UPDATE ON settings
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_settings_del
      AFTER DELETE ON settings
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_gap_events_ins
      AFTER INSERT ON gap_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_gap_events_upd
      AFTER UPDATE ON gap_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_gap_events_del
      AFTER DELETE ON gap_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_remediations_ins
      AFTER INSERT ON remediations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_remediations_upd
      AFTER UPDATE ON remediations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_remediations_del
      AFTER DELETE ON remediations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_model_usage_ins
      AFTER INSERT ON model_usage
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_model_usage_upd
      AFTER UPDATE ON model_usage
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_model_usage_del
      AFTER DELETE ON model_usage
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_budget_events_ins
      AFTER INSERT ON budget_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_budget_events_upd
      AFTER UPDATE ON budget_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_budget_events_del
      AFTER DELETE ON budget_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_scans_ins
      AFTER INSERT ON scans
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_scans_upd
      AFTER UPDATE ON scans
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_scans_del
      AFTER DELETE ON scans
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_synthesis_exposures_ins
      AFTER INSERT ON synthesis_exposures
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_synthesis_exposures_upd
      AFTER UPDATE ON synthesis_exposures
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_synthesis_exposures_del
      AFTER DELETE ON synthesis_exposures
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_routine_ins
      AFTER INSERT ON routine
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_routine_upd
      AFTER UPDATE ON routine
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_routine_del
      AFTER DELETE ON routine
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_routine_exceptions_ins
      AFTER INSERT ON routine_exceptions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_routine_exceptions_upd
      AFTER UPDATE ON routine_exceptions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_routine_exceptions_del
      AFTER DELETE ON routine_exceptions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_help_events_ins
      AFTER INSERT ON help_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_help_events_upd
      AFTER UPDATE ON help_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_help_events_del
      AFTER DELETE ON help_events
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigations_ins
      AFTER INSERT ON investigations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigations_upd
      AFTER UPDATE ON investigations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigations_del
      AFTER DELETE ON investigations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigation_entries_ins
      AFTER INSERT ON investigation_entries
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigation_entries_upd
      AFTER UPDATE ON investigation_entries
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigation_entries_del
      AFTER DELETE ON investigation_entries
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigation_refusals_ins
      AFTER INSERT ON investigation_refusals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigation_refusals_upd
      AFTER UPDATE ON investigation_refusals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_investigation_refusals_del
      AFTER DELETE ON investigation_refusals
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_results_ins
      AFTER INSERT ON exam_results
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_results_upd
      AFTER UPDATE ON exam_results
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_exam_results_del
      AFTER DELETE ON exam_results
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_video_suggestions_ins
      AFTER INSERT ON video_suggestions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_video_suggestions_upd
      AFTER UPDATE ON video_suggestions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_video_suggestions_del
      AFTER DELETE ON video_suggestions
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_migrations_ins
      AFTER INSERT ON migrations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_migrations_upd
      AFTER UPDATE ON migrations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS clock_migrations_del
      AFTER DELETE ON migrations
      BEGIN
        UPDATE change_clock SET counter = counter + 1;
      END;
