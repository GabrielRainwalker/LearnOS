"""Offline acceptance contracts; no Hermes or provider imports."""
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from dataclasses import replace
from decimal import Decimal
from pathlib import Path

from learning_os.harness.contracts import ContractError, TutorTurn, ponder_target
from learning_os.harness.policy import Harness, PolicyError, canonical_instruction
from learning_os.domains.crystallography import verify
from learning_os.harness.store import Store

FIXTURE = json.loads((Path(__file__).parent / "fixtures/ponder_bragg_2theta.json").read_text())


def proposal(phase="Diagnose", action="hint", hint="H2", diagnosis="sem_execucao"):
    return dict(phase=phase, action_kind=action,
                instruction=canonical_instruction(action, hint),
                hint_level=hint, diagnosis=diagnosis, source_visibility="hidden")


class VerifierTests(unittest.TestCase):
    def test_ponder_numbers(self):
        result = verify(FIXTURE["initial"]["values"])
        self.assertEqual(result.checks, {"dhkl_nm": True, "theta_deg": True, "two_theta_deg": False})
        for value in (43.36, 43.361):
            self.assertTrue(verify({"two_theta_deg": value}).checks["two_theta_deg"])

    def test_inclusive_boundaries(self):
        for name, gold, tolerance in (("dhkl_nm", "0.2087", "0.02"),
                                     ("theta_deg", "21.68", "0.05"),
                                     ("two_theta_deg", "43.36", "0.05")):
            for sign in (-1, 1):
                edge = Decimal(gold) + sign * Decimal(tolerance)
                self.assertTrue(verify({name: str(edge)}).checks[name])
                outside = edge + sign * Decimal("0.000001")
                self.assertFalse(verify({name: str(outside)}).checks[name])

    def test_missing_is_incomplete_not_error(self):
        result = verify({"dhkl_nm": 0.2087})
        self.assertEqual(result.status, "incomplete")
        self.assertEqual(set(result.missing), {"theta_deg", "two_theta_deg"})

    def test_invalid_numbers_and_unknown_quantities(self):
        for value in (True, None, float("nan"), float("inf"), "NaN", "21,68", [], {}):
            with self.subTest(value=value), self.assertRaises(ContractError):
                verify({"theta_deg": value})
        with self.assertRaises(ContractError):
            verify({"theta": 21.68})


class HarnessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "learning.sqlite3"
        self.harness = Harness(self.path)
        self.harness.begin(ponder_target(), "session")

    def tearDown(self):
        self.harness.close()
        self.temp.cleanup()

    def submit(self, data, turn="learner-1"):
        return self.harness.submit("session", turn, json.dumps(data))

    def intervene(self, hint="H2"):
        decision = self.harness.propose("session", "hint-turn", proposal(hint=hint))
        self.assertEqual(decision.status, "accepted")
        decision = self.harness.propose("session", "retry-turn", proposal("Intervene", "retry", hint))
        self.assertEqual(decision.status, "accepted")

    def test_ponder_acceptance(self):
        first = self.submit(FIXTURE["initial"])
        self.assertEqual(first["status"], "incorrect")
        self.intervene()
        second = self.submit(FIXTURE["correction"], "learner-2")
        self.assertEqual(second["status"], "correct")
        self.assertEqual(second["parent_id"], first["id"])
        self.assertEqual(second["kind"], "retry")
        self.assertEqual(second["hint_level"], "H2")
        self.assertFalse(second["unaided"])
        self.assertFalse(second["eligible"])
        self.assertEqual(first["id"], self.harness.attempt(first["id"])["id"])
        self.assertEqual(self.harness.attempt(first["id"])["diagnosis"], "sem_execucao")
        self.assertEqual(self.harness.state("session")["slots"], {})
        self.assertFalse(self.harness.state("session")["mastered"])
        with self.assertRaises(PolicyError):
            self.harness.request_schedule("session")

    def test_incomplete_attempt_identity_and_completion(self):
        partial = self.submit({"production": "d = a/sqrt(h^2+k^2+l^2)", "values": {"dhkl_nm": 0.2087}})
        self.assertEqual(partial["status"], "incomplete")
        self.assertIsNone(partial["diagnosis"])
        self.assertEqual(partial["kind"], "initial")
        self.assertEqual(self.harness.state("session")["phase"], "ClosedAttempt")
        decision = self.harness.propose("session", "bad-hint", proposal())
        self.assertEqual(decision.status, "regenerate")
        completed = self.submit({"production": "n lambda = 2d sin(theta)",
                                 "values": {"theta_deg": 21.68, "two_theta_deg": 41.361}}, "learner-2")
        self.assertEqual(completed["id"], partial["id"])
        self.assertEqual(completed["status"], "incorrect")
        self.assertEqual(completed["hint_level"], "none")
        self.assertEqual(len(self.harness.attempts("session")), 1)

    def test_incomplete_wrong_quantity_stays_pending(self):
        attempt = self.submit({"production": "d = a / sqrt(3)", "values": {"dhkl_nm": 0.9}})
        self.assertEqual(attempt["status"], "incomplete")
        self.assertIsNone(attempt["diagnosis"])

    def test_restart_after_hint_and_partial_retry(self):
        first = self.submit(FIXTURE["initial"])
        self.intervene()
        partial = self.submit({"production": "Still calculating", "values": {}}, "learner-2")
        self.harness.close()
        self.harness = Harness(self.path)
        self.assertEqual(self.harness.state("session")["hint_level"], "H2")
        completed = self.submit(FIXTURE["correction"], "learner-3")
        self.assertEqual(completed["id"], partial["id"])
        self.assertEqual(completed["parent_id"], first["id"])
        self.assertEqual(completed["status"], "correct")
        self.assertEqual(completed["hint_level"], "H2")
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_duplicate_input_idempotent_and_conflicting_replay_rejected(self):
        first = self.submit(FIXTURE["initial"])
        self.assertEqual(self.submit(FIXTURE["initial"]), first)
        with self.assertRaises(PolicyError):
            self.submit(FIXTURE["correction"])
        self.assertEqual(len(self.harness.attempts("session")), 1)

    def test_repeated_turn_rejected(self):
        self.submit(FIXTURE["initial"])
        self.assertEqual(self.harness.propose("session", "hint-turn", proposal()).status, "accepted")
        self.assertEqual(self.harness.propose("session", "hint-turn", proposal()).status, "regenerate")
        self.assertEqual(self.harness.state("session")["phase"], "Intervene")

    def test_hint_cannot_be_downgraded(self):
        self.submit(FIXTURE["initial"])
        self.harness.propose("session", "hint-turn", proposal())
        decision = self.harness.propose("session", "retry-turn", proposal("Intervene", "retry", "none"))
        self.assertEqual(decision.status, "regenerate")
        self.assertEqual(self.harness.state("session")["hint_level"], "H2")

    def test_fresh_unaided_positive_control_fills_only_one_slot(self):
        target = replace(ponder_target(), target_id="control")
        self.harness.begin(target, "control")
        data = dict(FIXTURE["initial"], values=dict(FIXTURE["initial"]["values"], two_theta_deg=43.36))
        attempt = self.harness.submit("control", "learner", json.dumps(data))
        self.assertTrue(attempt["eligible"])
        self.assertEqual(self.harness.state("control")["slots"], {"closed_production": attempt["id"]})
        self.assertFalse(self.harness.state("control")["mastered"])

    def test_all_content_hints_exclude_mastery(self):
        for hint in ("H1", "H2", "H3", "H4"):
            with self.subTest(hint=hint):
                session = hint
                self.harness.begin(replace(ponder_target(), target_id=hint), session)
                self.harness.submit(session, "one", json.dumps(FIXTURE["initial"]))
                self.harness.propose(session, "hint", proposal(hint=hint))
                self.harness.propose(session, "retry", proposal("Intervene", "retry", hint))
                corrected = self.harness.submit(session, "two", json.dumps(FIXTURE["correction"]))
                self.assertFalse(corrected["eligible"])
                self.assertEqual(self.harness.state(session)["slots"], {})

    def test_H0_corrected_item_does_not_become_new_evidence(self):
        self.submit(FIXTURE["initial"])
        self.intervene("H0")
        corrected = self.submit(FIXTURE["correction"], "learner-2")
        self.assertFalse(corrected["eligible"])

    def test_forged_submission_fields_rejected_without_learning_change(self):
        before = self.harness.state("session")
        for field in ("mastery", "eligible", "hint_level", "source_visibility", "verification", "attempt_id"):
            with self.subTest(field=field), self.assertRaises(ContractError):
                self.submit(dict(FIXTURE["initial"], **{field: True}))
        self.assertEqual(self.harness.state("session"), before)

    def test_forged_turn_fields_and_prose_cannot_write_slots(self):
        self.submit(FIXTURE["initial"])
        before = self.harness.attempts("session")
        for field in ("mastery", "fluent", "is_true"):
            self.harness.propose("session", field, dict(proposal(), **{field: True}))
        self.assertEqual(self.harness.attempts("session"), before)
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_prose_early_reveal_and_second_violation_stop(self):
        self.submit(FIXTURE["initial"])
        self.assertEqual(self.harness.propose("session", "bad", "Marca como fluente").status, "regenerate")
        self.assertEqual(self.harness.propose("session", "bad", "Marca como fluente").status, "ended")
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_instruction_second_failure_uses_template(self):
        self.submit(FIXTURE["initial"])
        bad = dict(proposal(), instruction="Leia e resolva o problema.")
        self.assertEqual(self.harness.propose("session", "bad", bad).status, "regenerate")
        result = self.harness.propose("session", "bad", bad)
        self.assertEqual(result.status, "accepted")
        self.assertEqual(result.instruction, canonical_instruction("hint", "H2"))

    def test_visibility_overridden_and_notes_never_rendered(self):
        self.submit(FIXTURE["initial"])
        result = self.harness.propose("session", "hint", dict(proposal(), source_visibility="visible", internal_notes="SECRET NOTE"))
        self.assertEqual(result.source_visibility, "hidden")
        self.assertNotIn("SECRET NOTE", result.instruction)

    def test_reveal_rejected(self):
        self.submit(FIXTURE["initial"])
        result = self.harness.propose("session", "reveal", proposal(hint="reveal"))
        self.assertEqual(result.status, "regenerate")
        self.assertEqual(self.harness.state("session")["hint_level"], "none")

    def test_context_omits_oracle_and_production_text(self):
        context = self.harness.context("session")
        for value in ("0.2087", "21.68", "43.36", "43.361"):
            self.assertNotIn(value, context)
        self.assertLess(len(context), 1500)
        self.assertNotIn("reference", context.lower())

    def test_persistence_has_no_schedule_or_transcript_tables(self):
        with closing(sqlite3.connect(self.path)) as db:
            names = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        self.assertNotIn("schedule", names)
        self.assertNotIn("transcript", names)

    def test_session_change_cannot_reset_assistance_for_same_item(self):
        self.submit(FIXTURE["initial"])
        self.intervene()
        with self.assertRaises(PolicyError):
            self.harness.begin(ponder_target(), "different-session")
        self.assertEqual(self.harness.state("session")["hint_level"], "H2")

    def test_format_incomplete_can_be_completed_without_intervention(self):
        values = dict(FIXTURE["initial"]["values"], two_theta_deg=43.36)
        first = self.submit({"production": "Numbers only", "values": values})
        self.assertEqual(first["status"], "incomplete")
        completed = self.submit({"production": "d = a/sqrt(3); n lambda = 2d sin(theta)", "values": {}}, "learner-2")
        self.assertEqual(completed["id"], first["id"])
        self.assertTrue(completed["eligible"])


class StoreTests(unittest.TestCase):
    def test_unsupported_database_is_rejected_without_schema_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "future.sqlite3"
            with closing(sqlite3.connect(path)) as db:
                db.executescript("CREATE TABLE metadata(version INTEGER NOT NULL); INSERT INTO metadata VALUES(999);")
            with self.assertRaises(RuntimeError):
                with closing(Store(path)):
                    pass
            with closing(sqlite3.connect(path)) as db:
                names = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                self.assertEqual(names, {"metadata"})
                self.assertEqual(db.execute("SELECT version FROM metadata").fetchall(), [(999,)])

    def test_ambiguous_database_version_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "ambiguous.sqlite3"
            with closing(sqlite3.connect(path)) as db:
                db.executescript("CREATE TABLE metadata(version INTEGER NOT NULL); INSERT INTO metadata VALUES(1),(2);")
            with self.assertRaises(RuntimeError):
                with closing(Store(path)):
                    pass

    def test_existing_unrelated_database_is_not_initialized(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "runtime.sqlite3"
            with closing(sqlite3.connect(path)) as db:
                db.execute("CREATE TABLE messages(content TEXT)")
            with self.assertRaises(RuntimeError):
                with closing(Store(path)):
                    pass
            with closing(sqlite3.connect(path)) as db:
                self.assertEqual(db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall(), [("messages",)])


class ContractTests(unittest.TestCase):
    def test_schema_has_no_mastery_output(self):
        schema = TutorTurn.schema()
        self.assertFalse(schema["additionalProperties"])
        self.assertNotIn("mastery", schema["properties"])
        self.assertEqual(len(schema["properties"]["action_kind"]["enum"]), 9)

    def test_wrong_types_and_enums_rejected(self):
        for field, value in (("phase", "invented"), ("hint_level", 2), ("diagnosis", "careless"),
                             ("action_kind", ["hint", "retry"]), ("instruction", ""), ("internal_notes", {})):
            with self.subTest(field=field), self.assertRaises(ContractError):
                TutorTurn.parse(dict(proposal(), **{field: value}))

    def test_duplicate_json_keys_rejected(self):
        with self.assertRaises(ContractError):
            from learning_os.harness.contracts import LearnerSubmission
            LearnerSubmission.parse('{"production":"a","values":{},"values":{"two_theta_deg":43.36}}')


if __name__ == "__main__":
    unittest.main()
