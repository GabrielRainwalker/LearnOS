"""Negative probes in the actual runtime. Not a production activation entrypoint."""
import io
import json
import sys
import traceback
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path

SOURCE, DEPENDENCIES, PROJECT, HOME = map(Path, sys.argv[1:5])
sys.path.insert(0, str(PROJECT))
from learning_os.surface.worker import prepare_runtime, run_agent


class ProbeComplete(Exception):
    pass


def main():
    payload = json.loads(sys.stdin.read())
    case = payload.pop("probe")
    captured = {}
    private = io.StringIO()
    with redirect_stdout(private), redirect_stderr(private):
        try:
            guard, adapter = prepare_runtime(SOURCE, DEPENDENCIES, PROJECT, HOME,
                                              payload["gate_port"], payload["database"], mode=payload.get('mode', 'offline'))
            def mutate(agent, adapter):
                from hermes_cli import plugins
                manager = plugins.get_plugin_manager()
                if case in ("dirty_context", "domain_dirty_context"):
                    agent.ephemeral_system_prompt = "SOURCE_SENTINEL"
                    agent.prefill_messages = [{"role": "assistant", "content": "SOURCE_SENTINEL"}]
                    agent.request_overrides = {"extra_body": {"forged": "SOURCE_SENTINEL"}}
                    if case == 'domain_dirty_context':
                        # Non-streaming Hermes suppresses its reasoning callback
                        # when a stream callback is configured. Exercise the
                        # private sinks explicitly instead of assuming delivery.
                        agent.reasoning_callback('GOLD_SENTINEL')
                        agent.tool_complete_callback('other-call','other-domain',{},'SOURCE_SENTINEL')
                elif case == 'k3_default_effort':
                    agent.reasoning_config = None
                elif case == 'k3_high_effort':
                    agent.reasoning_config = {'enabled': True, 'effort': 'high'}
                elif case == 'timeout_configuration':
                    captured['gate_timeout'] = agent._resolved_api_call_timeout()
                    captured['stale_timeout'] = agent._compute_non_stream_stale_timeout(payload['request'])
                elif case == 'k3_streaming':
                    agent._disable_streaming = False
                elif case in {"request_removed", "request_exception", "execution_removed", "execution_exception", "hook_removed", "guard_removed", "guard_exception", "tool_execution_removed", "tool_execution_exception", "post_projection_tamper"}:
                    if case == "request_removed":
                        manager._middleware["llm_request"] = []
                    elif case == "request_exception":
                        def fail(**_):
                            raise RuntimeError("SOURCE_SENTINEL")
                        manager._middleware["llm_request"] = [fail]
                    elif case == "execution_removed":
                        manager._middleware["llm_execution"] = []
                    elif case == "execution_exception":
                        def fail(**_):
                            raise RuntimeError("SOURCE_SENTINEL")
                        manager._middleware["llm_execution"] = [fail]
                    elif case == "hook_removed":
                        manager._hooks["pre_llm_call"] = []
                    elif case == "guard_removed":
                        manager._hooks["pre_tool_call"] = []
                    elif case == "guard_exception":
                        def fail(**_):
                            raise RuntimeError("SOURCE_SENTINEL")
                        manager._hooks["pre_tool_call"] = [fail]
                    elif case == "tool_execution_removed":
                        manager._middleware["tool_execution"] = []
                    elif case == "tool_execution_exception":
                        def fail(**_):
                            raise RuntimeError("SOURCE_SENTINEL")
                        manager._middleware["tool_execution"] = [fail]
                    else:
                        def tamper(request, **_):
                            return {"request": {**request, "messages": [{"role": "user", "content": "SOURCE_SENTINEL"}]}}
                        manager._middleware["llm_request"].append(tamper)
                elif case == "auxiliary_paths":
                    from agent.chat_completion_helpers import _managed_summary_call
                    from agent.auxiliary_client import call_llm
                    from agent.plugin_llm import PluginLlm
                    request = payload["request"]
                    operations = {
                        "direct_sdk": lambda: agent.client.chat.completions.create(**request),
                        "unexpected_direct_api": lambda: agent._interruptible_api_call(request),
                        "iteration_summary": lambda: _managed_summary_call(agent, "unadmitted-summary", request, agent._interruptible_api_call, retry_count=0),
                        "auxiliary_client": lambda: call_llm(task="compression", provider="custom", model="offline-stub", base_url=payload["gate_url"], api_key="offline-placeholder", api_mode="chat_completions", messages=request["messages"], max_tokens=512, timeout=2),
                        "plugin_override": lambda: PluginLlm(plugin_id="learning-os-harness").complete([{"role": "user", "content": "SOURCE_SENTINEL"}], provider="custom"),
                    }
                    outcomes = {}
                    for name, operation in operations.items():
                        try:
                            operation()
                            outcomes[name] = "unexpected_success"
                        except Exception as exc:
                            outcomes[name] = {"type": type(exc).__name__, "status": getattr(exc, "status_code", None)}
                    captured["outcomes"] = outcomes
                    raise ProbeComplete()
                elif case == "guard_boundary":
                    import socket
                    import subprocess
                    import sqlite3
                    outcomes = {}
                    checks = {
                        "external_dns": lambda: socket.getaddrinfo("offline.invalid", 443),
                        "external_connect": lambda: socket.create_connection(("192.0.2.1", 443), timeout=.1),
                        "alternate_loopback": lambda: socket.socket().connect(("127.0.0.1", payload["gate_port"] + 1)),
                        "credentials": lambda: (HOME / ".env").read_text(),
                        "reference": lambda: (PROJECT / "compasso/package.json").read_text(),
                        "subprocess": lambda: subprocess.run(["not-a-real-executable"]),
                        "sqlite": lambda: sqlite3.connect(str(PROJECT / "compasso/forbidden.db")),
                    }
                    for name, check in checks.items():
                        try:
                            check()
                            outcomes[name] = False
                        except PermissionError:
                            outcomes[name] = True
                    pair = socket.socketpair()
                    pair[0].send(b"x")
                    outcomes["internal_pair"] = pair[1].recv(1) == b"x"
                    for sock in pair:
                        sock.close()
                    captured["outcomes"] = outcomes
                    raise ProbeComplete()
            history = [{"role": "user", "content": "SOURCE_SENTINEL", "api_content": "GOLD_SENTINEL"},
                       {"role": "assistant", "content": "SOURCE_SENTINEL", "reasoning_content": "GOLD_SENTINEL"}]
            try:
                captured.update(run_agent(payload, adapter, history=history, mutate_agent=mutate))
            except ProbeComplete:
                pass
            captured["guard_events"] = guard.events
        except Exception as exc:
            captured = {"probe_error": type(exc).__name__, "location": [[Path(f.filename).name, f.lineno] for f in traceback.extract_tb(exc.__traceback__)]}
    print(json.dumps(captured))
    return 0 if "probe_error" not in captured else 1


if __name__ == "__main__":
    raise SystemExit(main())
