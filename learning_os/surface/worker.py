"""Credential-free installed-Hermes worker; launched with -I -S -B.

Audit installed before third-party imports. stdout/stderr and callbacks never cross
the learner boundary. This is containment for the pinned trusted Python runtime,
not an OS sandbox for arbitrary native or user-modified executable code.
"""
import io
import json
import os
import shutil
import sys
import threading
import time
import types
import traceback
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path

CONFIG = {
    "plugins": {"enabled": ["learning-os-harness"], "load_timeout_seconds": 0,
                "hook_callback_timeout": 0,
                "entries": {"learning-os-harness": {"settings": {"offline_test_mode": True}}}},
    "tools": {"tool_search": {"enabled": "off"}},
    "compression": {"enabled": False, "micro_compact": False},
    "auxiliary": {"title_generation": {"enabled": False, "model_upgrade_enabled": False}},
    "memory": {"memory_enabled": False, "user_profile_enabled": False},
    "agent": {"environment_probe": False, "api_max_retries": 1, "auto_recovery_cycles": 0},
}


class WorkerGuard:
    def __init__(self, scratch, source, dependencies, project, port):
        self.scratch = Path(scratch).resolve()
        self.source = Path(source).resolve()
        self.dependencies = Path(dependencies).resolve()
        self.project = Path(project).resolve()
        self.port = port
        self.events = []
        self._pair_admissions = {}
        self._lock = threading.RLock()
        self.database = None

    def deny(self, event):
        self.events.append(event)
        raise PermissionError("offline_boundary_denied")

    def audit(self, event, args):
        if event == "sqlite3.connect":
            name = str(args[0])
            if name != ":memory:":
                if name.startswith("file:"):
                    # Verified SessionDB read-only connection; no general URI/UNC permission.
                    path = self.scratch / "hermes-state.db"
                    if name != path.as_uri() + "?mode=ro":
                        self.deny("external_sqlite")
                else:
                    path = Path(name).resolve()
                if not path.is_relative_to(self.scratch) and path != self.database:
                    self.deny("external_sqlite")
        if event in {"socket.connect", "socket.connect_ex"}:
            sock, address = args[:2]
            with self._lock:
                pair = self._pair_admissions.get(id(sock))
            if address != ("127.0.0.1", self.port) and address != pair:
                self.deny(event)
        elif event == "socket.getaddrinfo":
            if args[0] != "127.0.0.1" or int(args[1]) != self.port:
                self.deny(event)
        elif event in {"socket.sendto", "subprocess.Popen", "os.system", "os.exec", "os.posix_spawn"}:
            self.deny(event)
        elif event == "open" and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).resolve()
            name = path.name.lower()
            if name == ".env" or name.startswith(".env.") or name in {"auth.json", "credentials.json"} or "profiles" in (p.lower() for p in path.parts):
                self.deny("credential_file")
            if any(p.lower().startswith(".hermes") for p in path.parts) and not path.is_relative_to(self.scratch):
                self.deny("live_profile_read")
            if path.suffix.lower()=='.pdf':
                self.deny('source_material_read')
            mode, flags = args[1:3]
            writing = (isinstance(mode, str) and any(c in mode for c in "wax+")) or (isinstance(flags, int) and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC))
            authorized_state = self.database and str(path) in {str(self.database), str(self.database) + "-journal", str(self.database) + "-wal", str(self.database) + "-shm"}
            if writing and not path.is_relative_to(self.scratch) and not authorized_state:
                self.deny("external_write")
            if path.is_relative_to(self.project) and not authorized_state and not any(path.is_relative_to(self.project / part) for part in ("learning_os", "tests/learning_os")):
                self.deny("source_material_read")
            hermes_root = self.source.parent
            if path.is_relative_to(hermes_root) and not path.is_relative_to(self.source) and not path.is_relative_to(self.dependencies) and not path.is_relative_to(Path(sys.base_prefix).resolve()):
                self.deny("live_profile_read")

    def install(self):
        import socket
        # Windows asyncio uses socketpair for its self-pipe. Admit only the exact
        # newly allocated client socket and private listener address, then revoke.
        def local_pair(family=socket.AF_INET, type=socket.SOCK_STREAM, proto=0):
            if family not in {socket.AF_INET, socket.AF_UNSPEC} or type != socket.SOCK_STREAM or proto != 0:
                self.deny("unsupported_socketpair")
            listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            client = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            accepted = None
            try:
                listener.bind(("127.0.0.1", 0))
                listener.listen(1)
                address = listener.getsockname()
                with self._lock:
                    self._pair_admissions[id(client)] = address
                client.connect(address)
                accepted, peer = listener.accept()
                if peer != client.getsockname() or client.getpeername() != address:
                    self.deny("socketpair_peer_mismatch")
                return accepted, client
            except BaseException:
                client.close()
                if accepted:
                    accepted.close()
                raise
            finally:
                with self._lock:
                    self._pair_admissions.pop(id(client), None)
                listener.close()
        socket.socketpair = local_pair
        sys.addaudithook(self.audit)


def prepare_runtime(source, dependencies, project, home, port, database=None, *, mode='offline'):
    if mode not in ('offline', 'kimi_mock', 'kimi_smoke'):
        raise RuntimeError('live_provider_activation_disabled')
    home = Path(home)
    for key in os.environ:
        if any(word in key.upper() for word in ("API_KEY", "TOKEN", "SECRET", "PASSWORD")):
            raise RuntimeError("credential_environment_inherited")
    guard = WorkerGuard(home, source, dependencies, project, port)
    guard.database = Path(database).resolve() if database else None
    guard.install()
    sys.dont_write_bytecode = True
    sys.path[:0] = [str(project), str(source), str(dependencies)]
    config = json.loads(json.dumps(CONFIG))
    if mode in ('kimi_mock', 'kimi_smoke'):
        config['plugins']['entries']['learning-os-harness']['settings']['offline_test_mode'] = False
    if mode == 'kimi_smoke':
        from learning_os.surface.timeout_policy import K3_LOW_TIMEOUTS
        config['providers'] = {'kimi-coding': {'request_timeout_seconds': K3_LOW_TIMEOUTS.gate,
                                             'stale_timeout_seconds': K3_LOW_TIMEOUTS.gate}}
    (home / "config.yaml").write_text(json.dumps(config), encoding="utf-8")
    cache = home / "cache"
    cache.mkdir(exist_ok=True)
    metadata = {"offline-stub": {"context_length": 65536, "max_completion_tokens": 512, "name": "offline-stub", "pricing": {}}}
    if mode in ('kimi_mock', 'kimi_smoke'):
        metadata['kimi-k3'] = {'context_length': 1048576, 'max_completion_tokens': 2048, 'name': 'kimi-k3', 'pricing': {}}
    (cache / "openrouter_model_metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
    bootstrap = types.ModuleType("hermes_bootstrap")
    # Do not run dependency sync or install bootstrap's unrestricted connector.
    bootstrap._happy_eyeballs_create_connection = lambda *_a, **_k: (_ for _ in ()).throw(PermissionError("offline_boundary_denied"))
    sys.modules["hermes_bootstrap"] = bootstrap
    import dotenv
    dotenv.load_dotenv = lambda *_a, **_k: False
    dotenv.dotenv_values = lambda *_a, **_k: {}
    from hermes_cli import env_loader, version_info
    from agent import secret_scope
    env_loader.load_hermes_dotenv = lambda *_a, **_k: []
    secret_scope.load_env_file = lambda *_a, **_k: {}
    secret_scope.build_profile_secret_scope = lambda *_a, **_k: {}
    version_info._run_git = lambda *_a, **_k: None
    from hermes_constants import set_hermes_home_override
    set_hermes_home_override(home)
    from hermes_cli import plugins
    empty = home / "empty-bundled"
    empty.mkdir(exist_ok=True)
    plugins.get_bundled_plugins_dir = lambda: empty
    plugin = home / "plugins/learning-os-harness"
    shutil.copytree(Path(project) / "learning_os/hermes/harness_plugin", plugin, dirs_exist_ok=True,
                    ignore=shutil.ignore_patterns("__pycache__"))
    plugins._reset_plugin_managers_for_tests()
    manager = plugins.get_plugin_manager()
    manager.discover_and_load()
    loaded = manager._plugins.get("learning-os-harness")
    if not loaded or not loaded.enabled:
        raise RuntimeError("plugin_registration_failed")
    return guard, loaded.module.adapter


def run_agent(payload, adapter, *, history=None, mutate_agent=None):
    from run_agent import AIAgent
    from hermes_state import SessionDB
    from learning_os.harness.policy import Harness
    harness = Harness(payload["database"])
    private_output = []
    def sink(channel):
        return lambda *args, **kwargs: private_output.append((channel, args, kwargs))
    db = SessionDB(Path(payload["home"]) / "hermes-state.db")
    agent = None
    mock = payload.get('mode') in ('kimi_mock', 'kimi_smoke')
    smoke = payload.get('mode') == 'kimi_smoke'
    from learning_os.surface.timeout_policy import K3_LOW_TIMEOUTS, offline_caps
    timeouts = offline_caps(payload['timeout_caps']) if 'timeout_caps' in payload else K3_LOW_TIMEOUTS
    if payload.get('mode', 'offline') not in ('offline', 'kimi_mock', 'kimi_smoke'):
        raise RuntimeError('live_provider_activation_disabled')
    try:
        init_started = time.monotonic()
        agent = AIAgent(base_url=payload["gate_url"], api_key="offline-placeholder", provider="kimi-coding" if mock else "custom",
                        api_mode="chat_completions", model="kimi-k3" if mock else "offline-stub", max_iterations=2,
                        enabled_toolsets=["learning_os"], quiet_mode=True, save_trajectories=False,
                        session_id=payload["session_id"], platform="learning-os-offline",
                        skip_context_files=True, load_soul_identity=False, skip_memory=True,
                        skip_background_review=True, checkpoints_enabled=False,
                        session_db=db, cwd=payload["home"], run_budget_seconds=timeouts.agent if smoke else 20,
                        max_tokens=1024 if smoke else 2048 if mock else 512, reasoning_config={"enabled": True, "effort": "low"} if mock else {"enabled": False},
                        stream_delta_callback=sink("stream"), reasoning_callback=sink("reasoning"),
                        tool_progress_callback=sink("progress"), tool_start_callback=sink("tool_start"), tool_complete_callback=sink("tool_complete"),
                        thinking_callback=sink("thinking"), interim_assistant_callback=sink("interim"), status_callback=sink("status"),
                        notice_callback=sink("notice"), event_callback=sink("event"))
        init_seconds = time.monotonic() - init_started
        if set(agent.valid_tool_names) != {"learning_os_tutor_turn"}:
            raise RuntimeError("unexpected_tool_surface")
        agent._disable_streaming = True if mock else not payload.get("stream", True)
        from learning_os.hermes.harness_plugin.adapter import _MockSurfaceBinding, _SmokeSurfaceBinding
        from learning_os.harness.diagnostic_scope import DiagnosticScope
        scope=DiagnosticScope.restore(payload['diagnostic_scope']) if 'diagnostic_scope' in payload else None
        adapter.bind_surface(harness, payload["session_id"], payload["request_id"],
                             payload["request"], agent.interrupt, payload["admission"],
                             binding=_SmokeSurfaceBinding() if smoke else _MockSurfaceBinding() if mock else None,scope=scope)
        if mutate_agent:
            mutate_agent(agent, adapter)
        with harness._store.lock:
            before = harness._store.db.execute("SELECT count FROM violations WHERE session_id=? AND turn_id=?",
                                              (payload["session_id"], payload["request_id"])).fetchone()
        before_count = before[0] if before else 0
        # Returned messages and final_response are private, never sent to the surface.
        conversation_started = time.monotonic()
        result = agent.run_conversation("continue", conversation_history=history or [])
        conversation_seconds = time.monotonic() - conversation_started
        accepted = harness.accepted_instruction(payload["session_id"], payload["request_id"])
        if not accepted and not smoke:
            with harness._store.lock:
                row = harness._store.db.execute("SELECT count FROM violations WHERE session_id=? AND turn_id=?",
                                                (payload["session_id"], payload["request_id"])).fetchone()
            if (row[0] if row else 0) == before_count:
                harness.propose(payload["session_id"], payload["request_id"], result.get("final_response", ""))
        return {"accepted": bool(accepted), "private_callbacks": len(private_output),
                "timings": {"agent_init_seconds": round(init_seconds, 6), "conversation_seconds": round(conversation_seconds, 6),
                    "tool_validation_seconds": round(getattr(adapter, 'validation_seconds', 0), 6),
                    "harness_transaction_seconds": round(harness._store.transaction_seconds, 6),
                    "harness_commit_seconds": round(harness._store.commit_seconds, 6)},
                "private_unsafe_seen": "UNSAFE_RUNTIME_SOURCE_SENTINEL" in str(private_output),
                "private_channels": sorted({event[0] for event in private_output}),
                "tool_names": sorted(agent.valid_tool_names)}
    finally:
        if agent:
            agent.close()
        db.close()
        harness.close()


def main():
    source, dependencies, project, home = map(Path, sys.argv[1:5])
    payload = json.loads(sys.stdin.read())
    private = io.StringIO()
    result = {"accepted": False, "error": "runtime_unavailable", "guard_events": []}
    guard = None
    with redirect_stdout(private), redirect_stderr(private):
        try:
            prepare_started = time.monotonic()
            guard, adapter = prepare_runtime(source, dependencies, project, home, payload["gate_port"], payload["database"], mode=payload.get('mode', 'offline'))
            prepare_seconds = time.monotonic() - prepare_started
            result = run_agent(payload, adapter)
            result['timings']['prepare_seconds'] = round(prepare_seconds, 6)
        except Exception as exc:
            result = {"accepted": False, "error": "runtime_unavailable", "error_type": type(exc).__name__,
                      "error_location": [[Path(frame.filename).name, frame.lineno] for frame in traceback.extract_tb(exc.__traceback__)]}
        result["guard_events"] = list(guard.events) if guard else ["worker_startup_failed"]
    # No exceptions, runtime strings, tool data or transcripts in the envelope.
    print(json.dumps(result))
    return 0 if not result["guard_events"] and "error" not in result else 1


if __name__ == "__main__":
    raise SystemExit(main())
