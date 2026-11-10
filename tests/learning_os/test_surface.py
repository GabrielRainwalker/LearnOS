import copy
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.harness.contracts import ponder_target
from learning_os.harness.policy import Harness, PolicyError
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.projection import build_request, verify_skills, SKILL_AUDIT
from learning_os.surface.session import SurfaceSession
from learning_os.surface.worker import WorkerGuard
from tests.learning_os.test_harness import FIXTURE, proposal


class ProjectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.harness = Harness(Path(self.temp.name) / "core.db")
        self.harness.begin(ponder_target(), "s")

    def tearDown(self):
        self.harness.close()
        self.temp.cleanup()

    def test_closed_skill_projection_excludes_teaching_and_oracle(self):
        verify_skills()
        request = build_request(self.harness, "s")
        wire = json.dumps(request, ensure_ascii=False)
        for prohibited in ("nλ", "sinθ", "sqrt", "h²", "difratômetro", "permitted_instruction", "0.2087", "21.68", "43.36", "tolerance", "eligible", "slots"):
            self.assertNotIn(prohibited, wire)
        self.assertEqual(set(SKILL_AUDIT), {"learning-protocol", "crystallography"})

    def test_learner_authored_equations_and_numbers_preserve_provenance(self):
        text = "nλ=2d sinθ; theta=21.68"
        request = build_request(self.harness, "s", learner_production=text)
        self.assertEqual(request["messages"][-1]["content"], text)
        self.assertNotIn(text, request["messages"][0]["content"])

    def test_public_failed_names_no_private_verifier_records(self):
        self.harness.submit("s", "a", json.dumps(FIXTURE["initial"]))
        context = json.loads(build_request(self.harness, "s")["messages"][1]["content"])
        self.assertEqual(context["failed"], ["two_theta_deg"])
        self.assertEqual(context["verdict"], "incorrect")
        self.assertIn("permitted_instructions", context)
        for private in ("values", "verification", "eligible", "reference", "tolerance", "slots"):
            self.assertNotIn(private, context)

    def test_changed_skill_requires_new_audit(self):
        with self.assertRaises(FileNotFoundError):
            verify_skills(self.temp.name)

    def test_unknown_error_is_fixed_code(self):
        request = build_request(self.harness, "s", error="SOURCE_SENTINEL")
        self.assertNotIn("SOURCE_SENTINEL", json.dumps(request))


class GateTests(unittest.TestCase):
    setUp = ProjectionTests.setUp
    tearDown = ProjectionTests.tearDown
    def test_serialized_body_exactness_and_missing_admission(self):
        request = build_request(self.harness, "s")
        gate = RequestGate(request)
        try:
            for field in ("messages", "tools", "model", "prefill", "api_content", "reasoning"):
                dirty = copy.deepcopy(request)
                dirty[field] = "SOURCE_SENTINEL"
                with self.assertRaises(PermissionError):
                    gate.admit(dirty, gate.token)
            with self.assertRaises(PermissionError):
                gate.admit(request, "")
            self.assertEqual(gate.calls, [])
        finally:
            gate.server.server_close()

    def test_stream_formats_and_budget(self):
        request = build_request(self.harness, "s")
        gate = RequestGate(request)
        try:
            gate.admit(request, gate.token)
            gate.admit({**request, "stream": True, "stream_options": {"include_usage": True}}, gate.token)
            with self.assertRaises(PermissionError):
                gate.admit(request, gate.token)
            self.assertEqual(len(gate.calls), 2)
        finally:
            gate.server.server_close()

    def test_wire_scalar_types_cannot_bypass_exact_admission(self):
        request = build_request(self.harness, "s")
        gate = RequestGate(request)
        try:
            for changes in ({"temperature": False}, {"max_tokens": 512.0}):
                with self.assertRaises(PermissionError):
                    gate.admit({**request, **changes}, gate.token)
            self.assertEqual(gate.calls, [])
        finally:
            gate.server.server_close()


class NoRuntime:
    def run(self, *_):
        raise AssertionError("deterministic operation must not call a model")


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.database = Path(self.temp.name) / "core.db"
        self.journal = Path(self.temp.name) / "journal.db"
        self.session = SurfaceSession(self.database, self.journal, NoRuntime())

    def tearDown(self):
        self.session.close()
        self.temp.cleanup()

    def test_public_parameters_match_fixture_without_private_data(self):
        snapshot = self.session.snapshot()
        self.assertEqual(snapshot["parameters"], FIXTURE["public_parameters"])
        self.assertEqual(set(snapshot), {"target", "parameters", "phase", "hint_level",
                                         "attempt_status", "stopped", "instructions", "request_id"})
        wire = json.dumps(snapshot)
        for private in ("0.2087", "21.68", "43.36", "41.361", "reference", "tolerance",
                        "verification", "mastered", "eligible", "slots", "production"):
            self.assertNotIn(private, wire)
        # Public metadata is never copied from a persisted verifier/target extension.
        snapshot["parameters"]["hkl"][0] = 999
        self.assertEqual(self.session.snapshot()["parameters"], FIXTURE["public_parameters"])

    def test_incomplete_refresh_restart_and_continuation_keep_attempt_identity(self):
        raw = json.dumps({"production": "d = pending", "values": {"dhkl_nm": .2087}})
        self.assertEqual(self.session.operate(self.session.snapshot()["request_id"], "attempt", raw),
                         {"status": "incomplete"})
        identity = self.session.harness.state(self.session.session_id)["current_attempt"]
        before = self.session.harness.attempt(identity)
        public = self.session.snapshot()
        self.assertEqual(public["attempt_status"], "incomplete")
        self.assertEqual((public["phase"], public["hint_level"]), ("ClosedAttempt", "none"))
        self.assertEqual(self.session.snapshot(), public)
        self.session.close()
        self.session = SurfaceSession(self.database, self.journal, NoRuntime())
        self.assertEqual(self.session.snapshot(), public)
        self.assertEqual(self.session.harness.attempt(identity), before)
        self.assertEqual(self.session.harness.state(self.session.session_id)["current_attempt"], identity)
        self.session.operate(public["request_id"], "attempt",
                             json.dumps({"production": "theta = pending", "values": {"theta_deg": 21.68}}))
        attempts = self.session.harness.attempts(self.session.session_id)
        self.assertEqual(len(attempts), 1)
        attempt = attempts[0]
        self.assertEqual((attempt["id"], attempt["kind"], attempt["status"]), (identity, "initial", "incomplete"))
        self.assertEqual(attempt["values"], {"dhkl_nm": .2087, "theta_deg": 21.68})
        self.assertEqual(attempt["production"], "d = pending\ntheta = pending")
        self.assertIsNone(attempt["parent_id"])
        self.assertIsNone(attempt["diagnosis"])
        self.assertEqual(attempt["hint_level"], "none")
        self.assertTrue(attempt["unaided"])
        self.assertFalse(attempt["eligible"])
        self.assertEqual(self.session.harness.state(self.session.session_id)["slots"], {})
        self.assertEqual(self.session.snapshot()["instructions"], [])

    def test_incomplete_same_identity_replay_and_conflict(self):
        token = self.session.snapshot()["request_id"]
        raw = json.dumps({"production": "d = pending", "values": {"dhkl_nm": .2087}})
        first = self.session.operate(token, "attempt", raw)
        self.assertEqual(first, {"status": "incomplete"})
        self.assertEqual(self.session.operate(token, "attempt", raw), first)
        with self.assertRaises(PolicyError):
            self.session.operate(token, "attempt", raw + " ")
        token2 = self.session.snapshot()["request_id"]
        self.session.operate(token2, "attempt", json.dumps({"production": "theta = pending", "values": {"theta_deg": 21.68}}))
        attempts = self.session.harness.attempts(self.session.session_id)
        self.assertEqual(len(attempts), 1)
        self.assertIsNone(attempts[0]["parent_id"])

    def test_correct_initial_no_llm_and_no_mastery_prose(self):
        token = self.session.snapshot()["request_id"]
        raw = json.dumps({"production": "d = a/sqrt(...); nλ = 2d sinθ", "values": {"dhkl_nm": .2087, "theta_deg": 21.68, "two_theta_deg": 43.36}})
        self.assertEqual(self.session.operate(token, "attempt", raw), {"status": "correct"})
        self.assertEqual(set(self.session.harness.state(self.session.session_id)["slots"]), {"closed_production"})
        self.assertNotIn("values", self.session.snapshot())

    def test_model_forged_evidence_rejected(self):
        token = self.session.snapshot()["request_id"]
        raw = json.dumps({**FIXTURE["initial"], "eligible": True, "slots": ["closed_production"]})
        self.assertEqual(self.session.operate(token, "attempt", raw), {"status": "withheld"})
        self.assertEqual(self.session.harness.attempts(self.session.session_id), [])

    def test_restart_restores_pending_initial_and_nonce(self):
        token = self.session.snapshot()["request_id"]
        self.session.operate(token, "attempt", json.dumps({"production": "d = pending", "values": {}}))
        before = self.session.snapshot()
        self.session.close()
        self.session = SurfaceSession(self.database, self.journal, NoRuntime())
        self.assertEqual(self.session.snapshot(), before)
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)), 1)

    def test_restart_inflight_never_regenerates(self):
        token = self.session.snapshot()["request_id"]
        self.session.journal.execute("UPDATE requests SET status='pending',kind='continue',body_hash='x' WHERE id=?", (token,))
        self.session.close()
        self.session = SurfaceSession(self.database, self.journal, NoRuntime())
        row = self.session.journal.execute("SELECT receipt FROM requests WHERE id=?", (token,)).fetchone()
        self.assertEqual(json.loads(row[0]), {"status": "interrupted"})

    def test_restart_recovers_committed_instruction(self):
        token = self.session.snapshot()["request_id"]
        self.session.harness.submit(self.session.session_id, "initial", json.dumps(FIXTURE["initial"]))
        self.session.journal.execute("UPDATE requests SET status='pending',kind='continue',body_hash='x' WHERE id=?", (token,))
        self.session.harness.propose(self.session.session_id, token, proposal())
        self.session.close()
        self.session = SurfaceSession(self.database, self.journal, NoRuntime())
        self.assertEqual(self.session.snapshot()["instructions"], [proposal()["instruction"]])
        self.assertEqual(self.session.snapshot()["hint_level"], "H2")

    def test_stop_is_trusted_and_deterministic(self):
        receipt = self.session.operate(self.session.snapshot()["request_id"], "stop")
        self.assertEqual(receipt["instruction"], "Encerre esta tentativa.")
        self.assertTrue(self.session.snapshot()["stopped"])

    def test_no_arbitrary_transcript_from_persistence(self):
        self.session.harness._store.db.execute("INSERT INTO accepted_turns VALUES(?,?,?,?)", (self.session.session_id, "bad", "SOURCE_SENTINEL", "hint"))
        with self.assertRaises(PolicyError):
            self.session.snapshot()

    def test_forged_cached_receipt_never_visible(self):
        token = self.session.snapshot()["request_id"]
        raw = json.dumps({"production": "d = pending", "values": {}})
        self.session.operate(token, "attempt", raw)
        self.session.journal.execute("UPDATE requests SET receipt=? WHERE id=?", (json.dumps({"status": "accepted", "instruction": "SOURCE_SENTINEL"}), token))
        with self.assertRaises(PolicyError):
            self.session.operate(token, "attempt", raw)

    def test_restart_after_capture_before_generation_requires_explicit_continue(self):
        token = self.session.snapshot()["request_id"]
        self.session.journal.execute("UPDATE requests SET status='pending',kind='attempt',body_hash='x' WHERE id=?", (token,))
        self.session.harness.submit(self.session.session_id, token, json.dumps(FIXTURE["initial"]))
        identity = self.session.harness.state(self.session.session_id)["current_attempt"]
        self.session.close()
        self.session = SurfaceSession(self.database, self.journal, NoRuntime())
        self.assertEqual(self.session.snapshot()["phase"], "Diagnose")
        self.assertEqual(self.session.harness.state(self.session.session_id)["current_attempt"], identity)
        self.assertEqual(self.session.snapshot()["instructions"], [])

    def test_concurrent_replay_captures_once(self):
        from concurrent.futures import ThreadPoolExecutor
        token = self.session.snapshot()["request_id"]
        raw = json.dumps({"production": "d = pending", "values": {}})
        with ThreadPoolExecutor(max_workers=4) as executor:
            receipts = list(executor.map(lambda _: self.session.operate(token, "attempt", raw), range(4)))
        self.assertEqual(receipts, [{"status": "incomplete"}] * 4)
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)), 1)
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[0]["production"], "d = pending")


class GuardPathTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.guard = WorkerGuard(self.root, self.root / "source", self.root / "deps", self.root / "project", 12345)

    def tearDown(self):
        self.temp.cleanup()

    def test_only_verified_read_only_native_sqlite_uri_allowed(self):
        self.guard.audit("sqlite3.connect", ((self.root / "hermes-state.db").as_uri() + "?mode=ro",))
        self.assertEqual(self.guard.events, [])

    def test_other_sqlite_uri_modes_and_targets_denied(self):
        for uri in ((self.root / "hermes-state.db").as_uri() + "?mode=rw",
                    (self.root / "other.db").as_uri() + "?mode=ro",
                    (self.root.parent / "other.db").as_uri() + "?mode=ro"):
            with self.assertRaises(PermissionError):
                self.guard.audit("sqlite3.connect", (uri,))

    def test_udp_and_direct_external_connect_denied(self):
        with self.assertRaises(PermissionError):
            self.guard.audit("socket.sendto", (None, ("127.0.0.1", 12345)))
        with self.assertRaises(PermissionError):
            self.guard.audit("socket.connect", (None, ("192.0.2.1", 443)))
