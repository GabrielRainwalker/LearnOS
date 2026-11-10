"""Actual installed Hermes modules, not copied implementations or a replacement loop.

Run only through run_offline.py. Audit guards precede every third-party/runtime import.
"""
import json
import os
import shutil
import sys
import tempfile
import time
import traceback
import types
import unittest
from pathlib import Path
from unittest.mock import patch

SOURCE, DEPENDENCIES, PROJECT, SCRATCH = map(Path, sys.argv[1:5])
del sys.argv[1:]
SCRATCH = SCRATCH.resolve()
for key in os.environ:
    if any(word in key.upper() for word in ("API_KEY", "TOKEN", "SECRET", "PASSWORD")):
        raise RuntimeError("credential variable inherited by offline worker")

GUARD_EVENTS = []
GUARD_DETAILS = []
EXPECTED_GUARD_EVENTS = []


def audit(event, args):
    if event in ("socket.connect", "socket.connect_ex", "socket.getaddrinfo", "subprocess.Popen"):
        GUARD_EVENTS.append(event)
        GUARD_DETAILS.append([event, [frame.name for frame in traceback.extract_stack(limit=8)]])
        raise PermissionError("network/process execution forbidden in offline worker")
    if event == "open" and isinstance(args[0], (str, bytes, os.PathLike)):
        path = Path(os.fsdecode(args[0])).resolve()
        name = path.name.lower()
        if name == ".env" or name.startswith(".env.") or name in ("auth.json", "credentials.json") or "profiles" in path.parts:
            GUARD_EVENTS.append("credential_file")
            GUARD_DETAILS.append(["credential_file", [frame.name for frame in traceback.extract_stack(limit=8)]])
            raise PermissionError("credential/profile file forbidden in offline worker")
        mode, flags = args[1], args[2]
        writing = (isinstance(mode, str) and any(c in mode for c in "wax+")) or (isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC))
        if writing and not path.is_relative_to(SCRATCH):
            GUARD_EVENTS.append("external_write")
            raise PermissionError("writes are confined to offline scratch")


sys.addaudithook(audit)
sys.dont_write_bytecode = True
sys.path[:0] = [str(PROJECT), str(SOURCE), str(DEPENDENCIES)]
# Importing Hermes' production bootstrap would sync dependencies. Tests do not run it.
sys.modules["hermes_bootstrap"] = types.ModuleType("hermes_bootstrap")
def forbidden_connect(*args, **kwargs):
    raise PermissionError("network disabled")
sys.modules["hermes_bootstrap"]._happy_eyeballs_create_connection = forbidden_connect
import dotenv
dotenv.load_dotenv = lambda *args, **kwargs: False
dotenv.dotenv_values = lambda *args, **kwargs: {}
from hermes_cli import env_loader
env_loader.load_hermes_dotenv = lambda *args, **kwargs: []  # never invoke a credential loader
from agent import secret_scope
secret_scope.load_env_file = lambda *args, **kwargs: {}
secret_scope.build_profile_secret_scope = lambda *args, **kwargs: {}
from hermes_cli import version_info
version_info._run_git = lambda *args, **kwargs: None

from hermes_cli import plugins
from hermes_constants import set_hermes_home_override, reset_hermes_home_override
from learning_os.harness.contracts import ponder_target
from learning_os.harness.policy import Harness, PolicyError
from learning_os.hermes.harness_plugin.adapter import TOOL_NAME
from tests.learning_os.test_harness import FIXTURE, proposal


class InstalledHermesTests(unittest.TestCase):
    def setUp(self):
        self.home = Path(tempfile.mkdtemp(dir=SCRATCH))
        self.home_token = set_hermes_home_override(self.home)
        plugin = self.home / "plugins/learning-os-harness"
        shutil.copytree(PROJECT / "learning_os/hermes/harness_plugin", plugin)
        (self.home / "config.yaml").write_text(json.dumps({
            "plugins": {"enabled": ["learning-os-harness"], "load_timeout_seconds": 0,
                        "hook_callback_timeout": 0,
                        "entries": {"learning-os-harness": {"settings": {"offline_test_mode": True}}}},
            "memory": {"memory_enabled": False, "user_profile_enabled": False},
            "agent": {"disabled_toolsets": ["memory", "skills", "delegation", "web", "terminal", "file", "vision"]}
        }), encoding="utf-8")
        empty = self.home / "empty-bundled"
        empty.mkdir()
        self.bundled = patch.object(plugins, "get_bundled_plugins_dir", return_value=empty)
        self.bundled.start()
        plugins._reset_plugin_managers_for_tests()
        self.manager = plugins.get_plugin_manager()
        self.manager.discover_and_load()
        loaded = self.manager._plugins.get("learning-os-harness")
        self.assertIsNotNone(loaded)
        self.assertTrue(loaded.enabled, loaded.error)
        self.adapter = loaded.module.adapter
        self.harness = Harness(self.home / "learning-os.sqlite3")
        self.harness.begin(ponder_target(), "session")
        self.adapter.bind_offline(self.harness, "session")

    def tearDown(self):
        self.harness.close()
        plugins._reset_plugin_managers_for_tests()
        self.bundled.stop()
        reset_hermes_home_override(self.home_token)

    def capture(self, raw, turn):
        from agent.turn_context import _collect_pre_llm_call_context
        messages = [{"role": "user", "content": raw}]
        self.adapter.allow_offline_history("session", messages)
        agent = types.SimpleNamespace(session_id="session", model="offline-stub", platform="cli", _persist_disabled=False)
        return _collect_pre_llm_call_context(agent, effective_task_id="task", turn_id=turn,
                                            original_user_message=raw, messages=messages, conversation_history=[])

    def dispatch(self, payload, turn, call):
        import model_tools
        return json.loads(model_tools.handle_function_call(TOOL_NAME, payload, session_id="session",
                          turn_id=turn, tool_call_id=call, task_id="task"))

    def build_wire(self, messages, context="", current=0):
        from agent.turn_context import build_api_messages
        agent = types.SimpleNamespace(_current_turn_timestamp=time.time(), ephemeral_system_prompt="",
                                      _copy_reasoning_content_for_api=lambda *args: None,
                                      _should_sanitize_tool_calls=lambda: False)
        return build_api_messages(agent, messages, current_turn_user_idx=current, ext_prefetch_cache=None,
                                  plugin_user_context=context, moa_config=None,
                                  active_system_prompt="Offline Ponder tutor.")[0]

    def test_real_discovery_hooks_dispatch_and_ponder(self):
        context = self.capture(json.dumps(FIXTURE["initial"]), "one")
        self.assertEqual(json.loads(context)["phase"], "Diagnose")
        for value in ("0.2087", "21.68", "43.36"):
            self.assertNotIn(value, context)
        self.assertTrue(self.dispatch(proposal(), "one", "hint-call")["ok"])
        self.capture("continue", "two")
        self.assertTrue(self.dispatch(proposal("Intervene", "retry", "H2"), "two", "retry-call")["ok"])
        self.capture(json.dumps(FIXTURE["correction"]), "three")
        attempts = self.harness.attempts("session")
        self.assertEqual([a["status"] for a in attempts], ["incorrect", "correct"])
        self.assertEqual(attempts[1]["parent_id"], attempts[0]["id"])
        self.assertFalse(attempts[1]["eligible"])
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_real_handler_rejects_registry_bypass(self):
        from tools.registry import registry
        self.capture(json.dumps(FIXTURE["initial"]), "one")
        result = json.loads(registry.dispatch(TOOL_NAME, proposal(), session_id="session"))
        self.assertFalse(result["ok"])
        self.assertEqual(self.harness.state("session")["phase"], "Diagnose")

    def test_real_dispatch_blocks_forgery_and_file_tool(self):
        import model_tools
        self.capture(json.dumps(FIXTURE["initial"]), "one")
        result = self.dispatch(dict(proposal(), fluent=True), "one", "forged")
        self.assertNotEqual(result.get("ok"), True)
        file_result = json.loads(model_tools.handle_function_call("read_file", {"path": "SOURCE_SENTINEL"},
                                  session_id="session", turn_id="one", tool_call_id="file", task_id="task"))
        self.assertIn("error", file_result)
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_actual_wire_clean_admission_and_source_sidecar_rejection(self):
        context = self.capture("continue", "one")
        clean = self.build_wire([{"role": "user", "content": "continue"}], context)
        self.adapter.allow_offline_wire("session", clean)
        self.adapter.assert_offline_wire("session", clean)
        for field in ("content", "api_content"):
            dirty = self.build_wire([{"role": "user", "content": "old reading", field: "SOURCE_SENTINEL"},
                                     {"role": "user", "content": "continue"}], context, current=1)
            self.assertIn("SOURCE_SENTINEL", json.dumps(dirty))  # Hermes really replays it
            with self.assertRaises(PolicyError):
                self.adapter.assert_offline_wire("session", dirty)

    def test_actual_hook_after_compacted_history_restores_hint(self):
        self.capture(json.dumps(FIXTURE["initial"]), "one")
        self.dispatch(proposal(), "one", "hint")
        context = self.capture("continue", "compacted")
        self.assertEqual(json.loads(context)["hint_level"], "H2")
        self.assertEqual(json.loads(context)["diagnosis"], "sem_execucao")

    def test_actual_final_transform_refuses_mastery_prose(self):
        from agent.turn_finalizer import apply_llm_output_transform
        self.capture(json.dumps(FIXTURE["initial"]), "one")
        self.dispatch(proposal(), "one", "hint")
        agent = types.SimpleNamespace(session_id="session", model="offline-stub", platform="cli")
        visible, changed, original = apply_llm_output_transform(agent, "Marca como fluente", turn_id="one")
        self.assertTrue(changed)
        self.assertEqual(original, "Marca como fluente")
        self.assertEqual(visible, proposal()["instruction"])
        self.assertEqual(self.harness.state("session")["slots"], {})

    def test_native_streaming_displays_unvalidated_text_before_final_transform(self):
        from hermes_cli.cli_stream_mixin import CLIStreamMixin
        emitted = []
        # Exercise the installed native streaming callback; capture its display sink.
        cli = types.SimpleNamespace(_emit_stream_text=emitted.append)
        CLIStreamMixin._stream_delta(cli, "SOURCE_SENTINEL: Marca como fluente\n")
        self.assertIn("SOURCE_SENTINEL", "".join(emitted))
        with self.assertRaises(PolicyError):
            self.adapter.activate_native_cli()

    def test_network_and_credentials_guards_active(self):
        import socket
        before = len(GUARD_EVENTS)
        with self.assertRaises(PermissionError):
            socket.getaddrinfo("offline.invalid", 443)
        with self.assertRaises(PermissionError):
            (self.home / ".env").read_text()
        self.assertEqual(GUARD_EVENTS[before:], ["socket.getaddrinfo", "credential_file"])
        EXPECTED_GUARD_EVENTS.extend(GUARD_EVENTS[before:])


if __name__ == "__main__":
    class TimedBoundaryResult(unittest.TextTestResult):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.timings = []
        def startTest(self, test):
            super().startTest(test)
            self.started = time.monotonic()
        def stopTest(self, test):
            self.timings.append({'id': test.id(), 'seconds': round(time.monotonic()-self.started,6)})
            super().stopTest(test)
    result = unittest.TextTestRunner(verbosity=2, resultclass=TimedBoundaryResult).run(unittest.defaultTestLoader.loadTestsFromTestCase(InstalledHermesTests))
    report = {"hermes_boundary_tests": result.testsRun, "runtime_failures": len(result.failures),
              "runtime_errors": len(result.errors), "runtime_skips": len(result.skipped),
              "native_cli_isolation": "failed_negative_probe_activation_disabled",
              "guard_events": GUARD_EVENTS,
              "unexpected_guard_events": list(GUARD_EVENTS), "guard_details": GUARD_DETAILS,
              "per_test": result.timings}
    for event in EXPECTED_GUARD_EVENTS:
        report["unexpected_guard_events"].remove(event)
    (SCRATCH / "runtime-result.json").write_text(json.dumps(report), encoding="utf-8")
    raise SystemExit(0 if result.wasSuccessful() and not report["unexpected_guard_events"] else 1)
