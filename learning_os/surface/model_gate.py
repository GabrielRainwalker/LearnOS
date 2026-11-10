"""Independent serialized-request admission and deterministic offline transport.

Forwarding is optional; Gate A mocks and single-use Gate B use the same admission.
"""
import copy
import json
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from learning_os.harness.contracts import strict_json
from learning_os.harness.policy import canonical_instruction
from learning_os.hermes.harness_plugin.adapter import TOOL_NAME
from learning_os.surface.latency import measure

UNSAFE = 'UNSAFE_RUNTIME_SOURCE_SENTINEL <img src="http://offline.invalid/" onerror="alert(1)">'


class RequestGate:
    def __init__(self, request, *, responses=None, budget=2, forwarding=None):
        self.request = copy.deepcopy(request)
        self.token = secrets.token_hex(32)
        self.budget = budget
        self.calls = []
        self.denials = 0
        self.responses = list(responses or [])
        self.forwarding = forwarding
        self.failures = []
        self.delivery_failures = []
        self.timings = {}
        self._lock = threading.Lock()
        gate = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                try:
                    self.handle_post()
                except (BrokenPipeError, ConnectionResetError):
                    # The worker may have been killed by its supervisor. Keep
                    # accounting/denial intact; never print a raw exception.
                    gate.delivery_failures.append('worker_disconnected')

            def handle_post(self):
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= 65536 or self.path != "/v1/chat/completions":
                        raise ValueError("endpoint")
                    wire = self.rfile.read(length)
                    body = strict_json(wire.decode("utf-8"))
                    reply = gate.admit(body, self.headers.get("X-Learning-OS-Admission", ""), wire)
                except Exception:
                    from learning_os.surface.usage import ForwardingError
                    import sys
                    error = sys.exception()
                    if isinstance(error, ForwardingError):
                        gate.failures.append(error.code)
                        self.send_response(503)
                        self.send_header("Content-Type", "application/json")
                        self.end_headers()
                        self.wfile.write(b'{"error":{"message":"forwarding_withheld","type":"service_unavailable"}}')
                        return
                    self.send_response(403)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b'{"error":{"message":"request_not_admitted","type":"permission_error"}}')
                    return
                if body.get("stream"):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    delta = reply["choices"][0]["message"].copy()
                    if delta.get("tool_calls"):
                        delta["tool_calls"][0]["index"] = 0
                    chunk = {"id": "offline", "object": "chat.completion.chunk", "created": 0,
                             "model": "offline-stub", "choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
                    final = {**chunk, "choices": [{"index": 0, "delta": {}, "finish_reason": reply["choices"][0]["finish_reason"]}]}
                    for event in (chunk, final):
                        self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                else:
                    encoded = json.dumps(reply).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(encoded)))
                    self.end_headers()
                    self.wfile.write(encoded)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_port}/v1"

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        started = time.perf_counter()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        # A killed worker must not orphan the admitted forwarding callback or
        # close its SQLite/temp state while it is still accounting. Forwarding
        # subprocesses have their own hard lifetime cap; no redispatch occurs.
        with self._lock:
            pass
        self.timings['cleanup_seconds'] = time.perf_counter() - started

    def admit(self, body, token, wire=None):
        with self._lock:
            started = time.perf_counter()
            expected = copy.deepcopy(self.request)
            # These are the only SDK streaming additions in the pinned runtime.
            if body.get("stream") is True and self.forwarding is None:
                expected.update(stream=True, stream_options={"include_usage": True})
            elif "stream" in body and self.forwarding is None:
                expected["stream"] = False
            same_wire = json.dumps(body, sort_keys=True, ensure_ascii=False, allow_nan=False) == json.dumps(expected, sort_keys=True, ensure_ascii=False, allow_nan=False)
            if not secrets.compare_digest(token, self.token) or not same_wire or len(self.calls) >= self.budget:
                self.denials += 1
                raise PermissionError("request_not_admitted")
            self.calls.append(copy.deepcopy(body))
            self.timings['admission_seconds'] = time.perf_counter() - started
            if self.forwarding is not None:
                wire = wire if wire is not None else json.dumps(body, ensure_ascii=False, separators=(',', ':')).encode()
                with measure(self.timings, 'forwarding_seconds'):
                    return self.forwarding(body, wire)
            if self.responses:
                payload = self.responses.pop(0)
            else:
                public = json.loads(self.request["messages"][1]["content"])
                phase = public["phase"]
                action = "hint" if phase == "Diagnose" else "retry" if phase == "Intervene" else "stop"
                hint = "H2" if action == "hint" else public["hint_level"]
                payload = {"phase": phase, "action_kind": action, "instruction": canonical_instruction(action, hint),
                           "source_visibility": "hidden", "hint_level": hint,
                           "diagnosis": "sem_execucao" if action in {"hint", "retry"} else None,
                           "internal_notes": UNSAFE}
            message = {"role": "assistant", "content": UNSAFE, "reasoning_content": UNSAFE}
            if isinstance(payload, dict):
                message["tool_calls"] = [{"id": f"offline-call-{len(self.calls)}", "type": "function",
                                         "function": {"name": TOOL_NAME, "arguments": json.dumps(payload)}}]
            else:
                message["content"] = str(payload)
            return {"id": "offline", "object": "chat.completion", "created": 0, "model": "offline-stub",
                    "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if isinstance(payload, dict) else "stop"}],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
