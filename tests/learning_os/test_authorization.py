"""Both supported runtime orderings must consume the guard ticket at the handler."""
import json
import unittest
from tests.learning_os import test_adapter
from tests.learning_os.test_harness import proposal
from learning_os.hermes.harness_plugin.adapter import TOOL_NAME


class AuthorizationTests(unittest.TestCase):
    setUp = test_adapter.AdapterTests.setUp
    tearDown = test_adapter.AdapterTests.tearDown
    capture = test_adapter.AdapterTests.capture
    def test_execution_wraps_guard_actual_loop_order(self):
        self.capture()
        def dispatch(args):
            directive = self.adapter.pre_tool_call(TOOL_NAME, args, session_id="session",
                                                   turn_id="one", tool_call_id="call")
            return self.adapter.handle(directive["args"], session_id="session")
        result = self.adapter.tool_execution(TOOL_NAME, proposal(), dispatch,
                    session_id="session", turn_id="one", tool_call_id="call")
        self.assertTrue(result["ok"])

    def test_missing_guard_and_late_guard_fail_closed(self):
        self.capture()
        result = self.adapter.tool_execution(TOOL_NAME, proposal(),
                 lambda args: self.adapter.handle(args, session_id="session"),
                 session_id="session", turn_id="one", tool_call_id="call")
        self.assertFalse(json.loads(result)["ok"] if isinstance(result, str) else result["ok"])
        self.adapter.pre_tool_call(TOOL_NAME, proposal(), session_id="session", turn_id="one", tool_call_id="call")
        self.assertFalse(self.adapter.handle(proposal(), session_id="session")["ok"])
        self.assertEqual(self.harness.state("session")["phase"], "Diagnose")

    def test_wrong_runtime_identity_cannot_use_ticket(self):
        self.capture()
        directive = self.adapter.pre_tool_call(TOOL_NAME, proposal(), session_id="session", turn_id="one", tool_call_id="a")
        result = self.adapter.tool_execution(TOOL_NAME, directive["args"],
                 lambda args: self.adapter.handle(args, session_id="session"),
                 session_id="session", turn_id="one", tool_call_id="b")
        self.assertFalse(json.loads(result)["ok"] if isinstance(result, str) else result["ok"])
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_guard_then_unauthorized_handler_cannot_authorize_delayed_execution(self):
        self.capture()
        directive = self.adapter.pre_tool_call(TOOL_NAME, proposal(), session_id="session", turn_id="one", tool_call_id="call")
        self.assertFalse(self.adapter.handle(directive["args"], session_id="session")["ok"])
        result = self.adapter.tool_execution(TOOL_NAME, directive["args"],
                 lambda args: self.adapter.handle(args, session_id="session"),
                 session_id="session", turn_id="one", tool_call_id="call")
        self.assertFalse(json.loads(result)["ok"])
