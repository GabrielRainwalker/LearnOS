import json
import tempfile
import unittest
from pathlib import Path

from learning_os.hermes.harness_plugin.adapter import Adapter, TOOL_NAME
from learning_os.harness.contracts import ponder_target
from learning_os.harness.policy import Harness, PolicyError
from tests.learning_os.test_harness import FIXTURE, proposal


class AdapterTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.harness = Harness(Path(self.temp.name) / "learning.sqlite3")
        self.harness.begin(ponder_target(), "session")
        self.adapter = Adapter(offline_test_mode=True)
        self.adapter.bind_offline(self.harness, "session")

    def tearDown(self):
        self.harness.close()
        self.temp.cleanup()

    def capture(self, raw=None, turn="one"):
        raw = raw or json.dumps(FIXTURE["initial"])
        history = [{"role": "user", "content": raw}]
        self.adapter.allow_offline_history("session", history)
        return self.adapter.pre_llm_call(session_id="session", turn_id=turn, user_message=raw, conversation_history=history)

    def test_default_and_native_activation_fail_closed(self):
        adapter = Adapter()
        with self.assertRaises(PolicyError):
            adapter.bind_offline(self.harness, "session")
        with self.assertRaises(PolicyError):
            self.adapter.activate_native_cli()
        self.assertEqual(adapter.pre_tool_call(TOOL_NAME, proposal(), session_id="session")["action"], "block")

    def test_unadmitted_source_history_does_not_capture_attempt(self):
        raw = json.dumps(FIXTURE["initial"])
        dirty = [{"role": "assistant", "content": "SOURCE_SENTINEL"}, {"role": "user", "content": raw}]
        with self.assertRaises(PolicyError):
            self.adapter.pre_llm_call(session_id="session", turn_id="one", user_message=raw, conversation_history=dirty)
        self.assertEqual(self.harness.attempts("session"), [])

    def test_handler_cannot_bypass_guard_or_runtime_identity(self):
        self.capture()
        self.assertFalse(self.adapter.handle(proposal(), session_id="session")["ok"])
        self.assertEqual(self.harness.state("session")["phase"], "Diagnose")

    def test_supported_execution_middleware_authorizes_one_exact_call(self):
        self.capture()
        directive = self.adapter.pre_tool_call(TOOL_NAME, proposal(), session_id="session", turn_id="one", tool_call_id="call")
        self.assertNotEqual(directive.get("action"), "block")
        payload = directive.get("args", proposal())
        result = self.adapter.tool_execution(TOOL_NAME, payload,
                     lambda args: self.adapter.handle(args, session_id="session"),
                     session_id="session", turn_id="one", tool_call_id="call")
        self.assertTrue(result["ok"])
        self.assertEqual(self.harness.state("session")["phase"], "Intervene")
        again = self.adapter.tool_execution(TOOL_NAME, payload,
                     lambda args: self.adapter.handle(args, session_id="session"),
                     session_id="session", turn_id="one", tool_call_id="call")
        self.assertFalse(json.loads(again)["ok"])

    def test_changed_arguments_after_guard_cannot_write(self):
        self.capture()
        directive = self.adapter.pre_tool_call(TOOL_NAME, proposal(), session_id="session", turn_id="one", tool_call_id="call")
        changed = dict(directive.get("args", proposal()), mastery=True)
        result = self.adapter.tool_execution(TOOL_NAME, changed, lambda args: self.adapter.handle(args, session_id="session"),
                                             session_id="session", turn_id="one", tool_call_id="call")
        self.assertFalse(json.loads(result)["ok"])
        self.assertEqual(self.harness.state("session")["phase"], "Diagnose")
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_other_tools_blocked_and_raw_output_withheld(self):
        self.capture()
        for tool in ("read_file", "terminal", "vision_analyze", "memory", "skill_manage", "unknown"):
            self.assertEqual(self.adapter.pre_tool_call(tool, {}, session_id="session", turn_id="one")["action"], "block")
        self.assertEqual(self.adapter.transform_llm_output("Marca como fluente", session_id="session", turn_id="one"),
                         "Learning_OS output withheld.")
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_outgoing_wire_requires_exact_offline_admission(self):
        clean = [{"role": "user", "content": "continue"}]
        self.adapter.allow_offline_wire("session", clean)
        self.adapter.assert_offline_wire("session", clean)
        for dirty in ([{"role": "system", "content": "SOURCE_SENTINEL"}, *clean],
                      [{"role": "user", "content": "continue", "api_content": "SOURCE_SENTINEL"}]):
            with self.assertRaises(PolicyError):
                self.adapter.assert_offline_wire("session", dirty)

    def test_context_reinjection_after_history_compaction_preserves_assistance(self):
        self.capture()
        self.harness.propose("session", "hint", proposal())
        context = self.capture("continue", "compacted")
        self.assertEqual(json.loads(context["context"])["hint_level"], "H2")
        self.assertEqual(self.harness.state("session")["slots"], {})


if __name__ == "__main__":
    unittest.main()
