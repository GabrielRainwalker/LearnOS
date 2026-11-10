"""Supported Hermes hooks/middleware, explicitly restricted to offline probes.

Neither pre_llm_call nor final-response transforms certify history/stream isolation.
No code here activates a CLI, loads a provider, reads profile files, or sends requests.
"""
import contextvars
import hashlib
import json
import threading
import time
from dataclasses import asdict

from learning_os.harness.contracts import TurnDecision
from learning_os.harness.policy import PolicyError

TOOL_NAME = "learning_os_tutor_turn"
_execution = contextvars.ContextVar("learning_os_authorized_execution", default=None)


class _MockSurfaceBinding:
    """Private trusted worker capability; cannot be constructed from tool fields.

    Authorizes the Gate A mock surface only, never native CLI or a real provider.
    """


class _SmokeSurfaceBinding:
    """Private smoke supervisor identity; never supplied by model arguments."""


def _fingerprint(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False).encode()).hexdigest()


class Adapter:
    def __init__(self, *, offline_test_mode=False):
        self.offline_test_mode = offline_test_mode is True
        self.harness = None
        self.session_id = None
        self._lock = threading.RLock()
        self._histories = set()
        self._wires = set()
        self._captured_turns = set()
        self._tickets = {}
        self._faulted = False
        self._finished_calls = set()
        self._surface_turn = None
        self._surface_request = None
        self._on_accepted = None
        self._admission = None
        self._mock_surface_bound = False

    def bind_surface(self, harness, session_id, logical_turn, request, on_accepted, admission, *, binding=None, scope=None):
        """Trusted isolated-worker binding. The supervisor has already captured input."""
        if type(binding) in (_MockSurfaceBinding, _SmokeSurfaceBinding):
            if self.harness is not None or not logical_turn or not admission:
                raise PolicyError('surface_binding_disabled')
            harness.state(session_id)
            self.harness, self.session_id = harness, session_id
            self._mock_surface_bound = True
        else:
            self.bind_offline(harness, session_id)
        self._surface_turn = logical_turn
        self._surface_request = request
        self._diagnostic_scope = scope
        self._check_request()
        public=json.loads(request['messages'][1]['content'])
        if 'binding' in public and harness.accepted_instruction(session_id,logical_turn):
            raise PolicyError('request_replay')
        self._on_accepted = on_accepted
        self._admission = admission

    def _check_request(self):
        if self._surface_request is not None:
            from learning_os.surface.projection import assert_current_request
            if getattr(self,'_diagnostic_scope',None) is not None:
                self._diagnostic_scope.check(self.harness,self.session_id,self._surface_turn,self._surface_request)
            else:
                assert_current_request(self.harness,self.session_id,self._surface_request)

    def llm_execution(self, request, next_call, *, session_id="", turn_id="", api_request_id="", **_):
        if self._surface_request is None:
            return next_call(request)
        self._bound(session_id)
        self._check_request()
        if turn_id not in self._captured_turns or not api_request_id or _fingerprint(request) != _fingerprint(self._surface_request):
            # Hermes may swallow this exception. The independent HTTP gate still denies it.
            raise PolicyError("request_not_authorized")
        return next_call({**request, "extra_headers": {"X-Learning-OS-Admission": self._admission}})

    def llm_request(self, request, **_):
        if self._surface_request is None:
            return None
        # Full replacement, including tools and all model-influencing kwargs.
        return {"request": json.loads(json.dumps(self._surface_request))}

    def _policy_turn(self, turn_id):
        return self._surface_turn or turn_id

    def activate_native_cli(self):
        raise PolicyError("native_cli_isolation_uncertified")

    def bind_offline(self, harness, session_id):
        """Trusted test-host API, not a tool or a model argument."""
        if not self.offline_test_mode or self.harness is not None:
            raise PolicyError("offline_binding_disabled")
        harness.state(session_id)
        self.harness, self.session_id = harness, session_id

    def _bound(self, session_id):
        if not (self.offline_test_mode or self._mock_surface_bound) or not self.harness or session_id != self.session_id or self._faulted:
            raise PolicyError("offline_session_not_authorized")

    def allow_offline_history(self, session_id, history):
        """Trusted fixture admits exact source-free messages; no content classifier."""
        self._bound(session_id)
        with self._lock:
            self._histories.add(_fingerprint(history))

    def allow_offline_wire(self, session_id, messages):
        self._bound(session_id)
        with self._lock:
            self._wires.add(_fingerprint(messages))

    def assert_offline_wire(self, session_id, messages):
        """Call at the stub transport boundary, not merely at context injection."""
        self._bound(session_id)
        with self._lock:
            if _fingerprint(messages) not in self._wires:
                raise PolicyError("outgoing_context_not_admitted")

    def pre_llm_call(self, *, session_id, turn_id, user_message, conversation_history, **_):
        if not (self.offline_test_mode or self._mock_surface_bound):
            return {"context": "Learning_OS learner-facing activation is disabled."}
        with self._lock:
            try:
                self._bound(session_id)
                if self._surface_turn:
                    if not turn_id or user_message != "continue":
                        raise PolicyError("unsupported_surface_runtime_input")
                    self._captured_turns.add(turn_id)
                    return {"context": ""}
                if not turn_id or _fingerprint(conversation_history) not in self._histories:
                    raise PolicyError("source_history_not_admitted")
                if isinstance(user_message, str) and user_message.lstrip().startswith("{"):
                    self.harness.submit(session_id, turn_id, user_message)
                elif user_message != "continue":
                    raise PolicyError("unsupported_learner_input")
                self._captured_turns.add(turn_id)
                return {"context": self.harness.context(session_id)}
            except Exception:
                # Hermes can swallow observer failures. Handler remains disabled after failure.
                self._faulted = True
                raise

    def pre_tool_call(self, tool_name, args, *, session_id="", turn_id="", tool_call_id="", **_):
        if not (self.offline_test_mode or self._mock_surface_bound):
            return {"action": "block", "message": "Learning_OS activation disabled"} if tool_name == TOOL_NAME else None
        with self._lock:
            try:
                self._bound(session_id)
                self._check_request()
                if tool_name != TOOL_NAME or turn_id not in self._captured_turns or not tool_call_id:
                    raise PolicyError("tool_not_authorized")
                if (session_id, turn_id, tool_call_id) in self._finished_calls:
                    raise PolicyError("stale_execution")
                proposal, selecting = args, False
                if self._surface_request is not None:
                    from learning_os.surface.instruction_selection import is_selection_request, resolve, SelectionError
                    if is_selection_request(self._surface_request):
                        selecting = True
                        try:
                            proposal = asdict(resolve(args, self._surface_request))
                        except SelectionError:
                            # No arbitrary prose repair. Record a normal invalid
                            # proposal, with no model values persisted or shown.
                            proposal = {}
                prepared = self.harness.prepare_proposal(session_id, self._policy_turn(turn_id), proposal,
                                                         request=self._surface_request,scope=getattr(self,'_diagnostic_scope',None))
                if isinstance(prepared, TurnDecision):
                    if self._surface_turn and self._on_accepted:
                        self._on_accepted()  # public interrupt also bounds rejected tool turns
                    return {"action": "block", "message": f"Learning_OS {prepared.status}: {prepared.error}"}
                # This commit merges modify fields into original arguments.
                # Keep wire IDs intact; resolve again only after ticket consume.
                canonical = args if selecting else asdict(prepared)
                self._tickets[(session_id, turn_id, tool_call_id)] = _fingerprint(canonical)
                return {"action": "modify", "args": canonical}
            except (ValueError, TypeError):
                return {"action": "block", "message": "Learning_OS tool not authorized"}

    def tool_execution(self, tool_name, args, next_call, *, session_id="", turn_id="", tool_call_id="", **_):
        if tool_name != TOOL_NAME:
            return next_call(args)
        key = (session_id, turn_id, tool_call_id)
        with self._lock:
            try:
                self._bound(session_id)
                if not turn_id or not tool_call_id or key in self._finished_calls:
                    raise PolicyError("stale_execution")
            except (ValueError, TypeError):
                return json.dumps({"ok": False, "error": "missing_guard_admission"})
        token = _execution.set(key)
        try:
            result = next_call(args)
            if isinstance(result, dict) and result.get("ok") is False:
                return json.dumps(result)
            return result
        finally:
            _execution.reset(token)
            with self._lock:
                self._finished_calls.add(key)
                self._tickets.pop(key, None)

    def handle(self, args, *, session_id="", **_):
        timing_started = time.perf_counter()
        with self._lock:
            try:
                self._bound(session_id)
                identity = _execution.get()
                if identity is None or identity[0] != session_id:
                    # A guard followed by an unauthorized dispatch must not leave
                    # a ticket available for a delayed execution frame.
                    for key in list(self._tickets):
                        if key[0] == session_id:
                            self._tickets.pop(key, None)
                    raise PolicyError("missing_runtime_authorization")
                if self._tickets.pop(identity, None) != _fingerprint(args):
                    raise PolicyError("missing_guard_admission")
                # Core checks again under a SQLite write transaction: previews cannot grant slots.
                proposal = args
                if self._surface_request is not None:
                    from learning_os.surface.instruction_selection import is_selection_request, resolve
                    if is_selection_request(self._surface_request):
                        proposal = asdict(resolve(args, self._surface_request))
                decision = self.harness.propose(session_id, self._policy_turn(identity[1]), proposal,
                                               request=self._surface_request,scope=getattr(self,'_diagnostic_scope',None))
                if decision.status == "accepted" and self._on_accepted:
                    self._on_accepted()
                return {"ok": decision.status == "accepted", "instruction": decision.instruction,
                        "source_visibility": "hidden", "error": decision.error}
            except (ValueError, TypeError):
                return {"ok": False, "error": "missing_runtime_authorization"}
            finally:
                self.validation_seconds = time.perf_counter() - timing_started

    def transform_llm_output(self, response_text, *, session_id="", turn_id="", **_):
        # This is a final-text projection only; the CLI can already have streamed raw text.
        with self._lock:
            try:
                self._bound(session_id)
                if self._surface_turn:
                    return self.harness.accepted_instruction(session_id, self._surface_turn) or "Learning_OS output withheld."
                instruction = self.harness.accepted_instruction(session_id, turn_id)
                if response_text != instruction:
                    self.harness.propose(session_id, turn_id, response_text)
                return instruction or "Learning_OS output withheld."
            except (ValueError, TypeError):
                return "Learning_OS output withheld."
