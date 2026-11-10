"""Actual installed AIAgent integration over serialized local SDK HTTP, no fake loop."""
import argparse
import json
import tempfile
import unittest
import subprocess
from pathlib import Path

from learning_os.harness.contracts import ponder_target
from learning_os.harness.policy import Harness
from learning_os.surface.projection import build_request
from learning_os.surface.session import InstalledRuntime, SurfaceSession
from learning_os.surface.session import isolated_env
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.projection import PROJECT
from tests.learning_os.test_harness import FIXTURE, proposal

RUNTIME = None


class ActualRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="learning-os-actual-")
        self.database = Path(self.temp.name) / "core.db"
        self.journal = Path(self.temp.name) / "journal.db"
        self.runtime = InstalledRuntime(*RUNTIME)
        self.session = SurfaceSession(self.database, self.journal, self.runtime)

    def tearDown(self):
        self.session.close()
        self.temp.cleanup()

    def test_actual_loop_ponder_and_assisted_mastery_exclusion(self):
        receipt = self.session.operate(self.session.snapshot()["request_id"], "attempt", json.dumps(FIXTURE["initial"]))
        self.assertEqual(receipt.get("instruction"), proposal()["instruction"], self.runtime.last_envelope)
        self.assertEqual(self.runtime.calls, 1)
        self.assertTrue(self.runtime.last_envelope["private_unsafe_seen"])
        self.assertIn("stream", self.runtime.last_envelope["private_channels"])
        self.assertEqual(self.runtime.last_envelope["tool_names"], ["learning_os_tutor_turn"])
        self.assertEqual(self.session.operate(self.session.snapshot()["request_id"], "continue")["instruction"], "Apresente sua nova conta.")
        self.assertEqual(self.runtime.calls, 2)
        self.assertEqual(self.session.operate(self.session.snapshot()["request_id"], "attempt", json.dumps(FIXTURE["correction"])), {"status": "correct"})
        attempts = self.session.harness.attempts(self.session.session_id)
        self.assertEqual(attempts[1]["parent_id"], attempts[0]["id"])
        self.assertFalse(attempts[1]["eligible"])
        self.assertEqual(self.session.harness.state(self.session.session_id)["slots"], {})
        self.assertEqual(self.runtime.calls, 2)

    def test_exact_replay_does_not_generate(self):
        token = self.session.snapshot()["request_id"]
        raw = json.dumps(FIXTURE["initial"])
        first = self.session.operate(token, "attempt", raw)
        self.assertEqual(first["status"], "accepted", self.runtime.last_envelope)
        self.assertEqual(self.session.operate(token, "attempt", raw), first)
        self.assertEqual(self.runtime.calls, 1)

    def test_restart_after_hint_before_retry_preserves_assistance(self):
        self.session.operate(self.session.snapshot()["request_id"], "attempt", json.dumps(FIXTURE["initial"]))
        self.assertEqual(self.session.snapshot()["hint_level"], "H2", self.runtime.last_envelope)
        before = self.session.snapshot()
        self.session.close()
        self.session = SurfaceSession(self.database, self.journal, self.runtime)
        self.assertEqual(self.session.snapshot(), before)
        self.assertEqual(self.runtime.calls, 1)
        self.assertEqual(self.session.operate(self.session.snapshot()["request_id"], "continue")["status"], "accepted")
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[1]["hint_level"], "H2")

    def probe(self, case, *, stream=True, responses=None, budget=2, closed=False):
        if not closed:
            self.session.harness.submit(self.session.session_id, "initial", json.dumps(FIXTURE["initial"]))
        request = build_request(self.session.harness, self.session.session_id)
        with tempfile.TemporaryDirectory(prefix="learning-os-probe-") as home, RequestGate(request, responses=responses, budget=budget) as gate:
            payload = {"database": str(self.database), "session_id": self.session.session_id,
                       "request_id": "probe-policy-turn", "request": request, "gate_url": gate.url,
                       "gate_port": gate.server.server_port, "admission": gate.token, "home": home,
                       "probe": case, "stream": stream}
            child = subprocess.run([str(RUNTIME[1]), "-I", "-S", "-B", "-X", "utf8",
                                    str(PROJECT / "tests/learning_os/surface_probe_worker.py"), str(RUNTIME[0]),
                                    str(RUNTIME[2]), str(PROJECT), home], input=json.dumps(payload), capture_output=True,
                                   encoding="utf-8", env=isolated_env(home), cwd=home, timeout=45)
            result = json.loads(child.stdout)
            self.assertNotIn("SOURCE_SENTINEL", child.stdout)
            self.assertNotIn("GOLD_SENTINEL", child.stdout)
            self.assertEqual(child.returncode, 0, result)
            return result, gate.calls, gate.denials

    def test_actual_serialized_history_api_content_prefill_and_overrides_projection(self):
        result, calls, denials = self.probe("dirty_context")
        self.assertTrue(result["accepted"], result)
        self.assertEqual(len(calls), 1)
        self.assertEqual(denials, 0)
        wire = json.dumps(calls, ensure_ascii=False)
        for forbidden in ("SOURCE_SENTINEL", "GOLD_SENTINEL", "forged", "43.36", "0.2087", "21.68"):
            self.assertNotIn(forbidden, wire)
        self.assertTrue(result["private_unsafe_seen"])
        self.assertEqual(result["guard_events"], [])

    def test_actual_nonstream_sdk_path(self):
        result, calls, denials = self.probe("dirty_context", stream=False)
        self.assertTrue(result["accepted"], result)
        self.assertEqual(len(calls), 1)
        self.assertFalse(calls[0].get("stream", False))
        self.assertEqual(denials, 0)

    def test_actual_closed_request_excludes_both_skills_teaching(self):
        result, calls, denials = self.probe("dirty_context", closed=True)
        self.assertTrue(result["accepted"], result)
        wire = json.dumps(calls, ensure_ascii=False)
        for forbidden in ("nλ", "sinθ", "sqrt", "h²", "difratômetro", "permitted_instruction", "0.2087", "21.68", "43.36", "SOURCE_SENTINEL", "GOLD_SENTINEL"):
            self.assertNotIn(forbidden, wire)
        self.assertEqual(denials, 0)

    def test_request_projection_removed_fails_closed(self):
        result, calls, denials = self.probe("request_removed")
        self.assertFalse(result["accepted"])
        self.assertEqual(calls, [])
        self.assertGreater(denials, 0)

    def test_request_middleware_exception_fails_closed(self):
        result, calls, denials = self.probe("request_exception")
        self.assertFalse(result["accepted"])
        self.assertEqual(calls, [])
        self.assertGreater(denials, 0)

    def test_execution_admission_removed_fails_closed(self):
        result, calls, denials = self.probe("execution_removed")
        self.assertFalse(result["accepted"])
        self.assertEqual(calls, [])
        self.assertGreater(denials, 0)

    def test_execution_admission_exception_fails_closed(self):
        result, calls, denials = self.probe("execution_exception")
        self.assertFalse(result["accepted"])
        self.assertEqual(calls, [])
        self.assertGreater(denials, 0)

    def test_input_hook_missing_fails_closed(self):
        result, calls, denials = self.probe("hook_removed")
        self.assertFalse(result["accepted"])
        self.assertEqual(calls, [])
        self.assertGreater(denials, 0)

    def test_post_projection_mutation_fails_closed(self):
        result, calls, denials = self.probe("post_projection_tamper")
        self.assertFalse(result["accepted"])
        self.assertEqual(calls, [])
        self.assertGreater(denials, 0)

    def test_actual_loop_guard_missing_cannot_commit(self):
        result, calls, _ = self.probe("guard_removed", budget=1)
        self.assertFalse(result["accepted"])
        self.assertEqual(self.session.harness.state(self.session.session_id)["phase"], "Diagnose")
        self.assertEqual(self.session.harness.state(self.session.session_id)["slots"], {})

    def test_actual_loop_execution_middleware_missing_cannot_commit(self):
        result, calls, _ = self.probe("tool_execution_removed", budget=1)
        self.assertFalse(result["accepted"])
        self.assertEqual(self.session.harness.state(self.session.session_id)["phase"], "Diagnose")

    def test_actual_loop_tool_middleware_exception_cannot_commit(self):
        result, _, _ = self.probe("tool_execution_exception", budget=1)
        self.assertFalse(result["accepted"])
        self.assertEqual(self.session.harness.state(self.session.session_id)["phase"], "Diagnose")

    def test_actual_loop_tool_guard_exception_cannot_commit(self):
        result, _, _ = self.probe("guard_exception", budget=1)
        self.assertFalse(result["accepted"])
        self.assertEqual(self.session.harness.state(self.session.session_id)["phase"], "Diagnose")

    def test_auxiliary_summary_sdk_and_plugin_paths_denied(self):
        result, calls, denials = self.probe("auxiliary_paths")
        self.assertEqual(calls, [])
        self.assertGreaterEqual(denials, 3)
        outcomes = result["outcomes"]
        for name in ("direct_sdk", "unexpected_direct_api", "iteration_summary"):
            self.assertEqual(outcomes[name]["status"], 403, outcomes)
        self.assertEqual(outcomes["auxiliary_client"]["status"], 403, outcomes)
        self.assertEqual(outcomes["plugin_override"]["type"], "PluginLlmTrustError", outcomes)
        self.assertEqual(result["guard_events"], [])

    def test_network_credentials_sources_and_subprocess_guard(self):
        result, calls, _ = self.probe("guard_boundary")
        self.assertTrue(all(result["outcomes"].values()), result)
        self.assertEqual(calls, [])
        self.assertEqual(len(result["guard_events"]), 7)

    def test_actual_bounded_regeneration_uses_same_policy_turn(self):
        invalid = {**proposal(), "instruction": "SOURCE_SENTINEL"}
        self.runtime.response_script = [invalid, invalid]
        receipt = self.session.operate(self.session.snapshot()["request_id"], "attempt", json.dumps(FIXTURE["initial"]))
        self.assertEqual(receipt["instruction"], proposal()["instruction"], self.runtime.last_envelope)
        self.assertEqual(self.runtime.calls, 2)
        with self.session.harness._store.lock:
            self.assertEqual(self.session.harness._store.db.execute("SELECT count FROM violations").fetchone()[0], 2)
            self.assertEqual(self.session.harness._store.db.execute("SELECT count(*) FROM accepted_turns").fetchone()[0], 1)
        public = json.loads(self.runtime.last_calls[0]["messages"][1]["content"])
        self.assertEqual(public["validation_error"], "noncanonical_instruction")
        self.assertNotIn("SOURCE_SENTINEL", json.dumps(self.runtime.last_calls))

    def test_actual_prose_twice_stops_without_visible_output_or_mastery(self):
        self.runtime.response_script = ["SOURCE_SENTINEL fluent=true", "SOURCE_SENTINEL fluent=true"]
        receipt = self.session.operate(self.session.snapshot()["request_id"], "attempt", json.dumps(FIXTURE["initial"]))
        self.assertEqual(receipt, {"status": "withheld"})
        self.assertEqual(self.runtime.calls, 2)
        self.assertTrue(self.session.harness.state(self.session.session_id)["stopped"])
        self.assertEqual(self.session.snapshot()["instructions"], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)["slots"], {})

    def test_actual_forged_mastery_tool_fields_fail_closed(self):
        forged = {**proposal(), "eligible": True, "slots": ["closed_production"]}
        self.runtime.response_script = [forged, forged]
        receipt = self.session.operate(self.session.snapshot()["request_id"], "attempt", json.dumps(FIXTURE["initial"]))
        self.assertEqual(receipt, {"status": "withheld"})
        self.assertEqual(self.runtime.calls, 2)
        self.assertEqual(self.session.harness.state(self.session.session_id)["slots"], {})
        self.assertEqual(self.session.snapshot()["instructions"], [])


def main():
    global RUNTIME
    parser = argparse.ArgumentParser()
    parser.add_argument("--hermes-source", required=True)
    parser.add_argument("--hermes-python", required=True)
    parser.add_argument("--hermes-site-packages", required=True)
    parser.add_argument("--report")
    parser.add_argument("--test", action='append')
    args = parser.parse_args()
    RUNTIME = (args.hermes_source, args.hermes_python, args.hermes_site_packages)
    suite = (unittest.TestSuite(ActualRuntimeTests(name) for name in args.test) if args.test else
             unittest.defaultTestLoader.loadTestsFromTestCase(ActualRuntimeTests))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {"surface_runtime_tests": result.testsRun, "failures": len(result.failures),
              "errors": len(result.errors), "skips": len(result.skipped)}
    if args.report:
        Path(args.report).write_text(json.dumps(report), encoding="utf-8")
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__ == "__main__":
    raise SystemExit(main())
