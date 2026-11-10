"""Gate A only: actual K3 forwarding, restricted to a local synthetic HTTPS peer.

This module has no real-provider activation or credential-path option.
"""
import copy
import importlib.util
import json
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit

from learning_os.surface.session import InstalledRuntime, isolated_env
from learning_os.surface.latency import measure
from learning_os.surface.projection import PROJECT
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.usage import UsageLedger, ForwardingError, BODY_LIMIT, COMPLETION_LIMIT

SYNTHETIC_KEY = 'GATE_A_SYNTHETIC_NON_CREDENTIAL'


class MockTarget:
    def __init__(self, url, ca_file):
        try:
            parts = urlsplit(url)
            valid = (parts.scheme == 'https' and parts.hostname == '127.0.0.1' and parts.port is not None
                     and parts.port > 0 and parts.path == '/v1' and not parts.username and not parts.password
                     and not parts.query and not parts.fragment)
        except ValueError:
            valid = False
        if not valid:
            raise ForwardingError('mock_only_boundary')
        ca = Path(ca_file).resolve()
        if ca.name != 'mock-ca.pem' or any(part.lower() in ('profiles', '.hermes') for part in ca.parts):
            raise ForwardingError('mock_only_boundary')
        self.url, self.port, self.ca_file = url, parts.port, ca


def k3_request(request, sanitizer):
    from learning_os.surface.instruction_selection import project
    value = project(request)
    for key in ('temperature', 'max_tokens'):
        value.pop(key, None)
    value.update(model='kimi-k3', reasoning_effort='low', max_completion_tokens=COMPLETION_LIMIT,
                 tool_choice='required', stream=False)
    value['tools'] = sanitizer(value['tools'])
    return value


def installed_sanitizer(source):
    # This installed pure helper imports only stdlib, not Hermes credential loaders.
    path = Path(source) / 'agent/moonshot_schema.py'
    spec = importlib.util.spec_from_file_location('learning_os_verified_moonshot_schema', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.sanitize_moonshot_tools


class MockForwardingRuntime(InstalledRuntime):
    mode = 'kimi_forwarding_mock'

    def __init__(self, source, python, dependencies, target, journal, *, clock=None):
        if not isinstance(target, MockTarget):
            raise ForwardingError('mock_only_boundary')
        super().__init__(source, python, dependencies)
        self.target = target
        self.sanitizer = installed_sanitizer(source)
        # Validate the installed helper BEFORE opening SQLite. Constructor
        # failure must not leave an unowned connection locking a temporary DB.
        self.ledger = UsageLedger(journal, **({'clock': clock} if clock else {}))
        self.generations = {}
        self.last_forwarder = {}
        self.last_forwarder_timings = {}

    def project_request(self, request):
        return k3_request(request, self.sanitizer)

    def close(self):
        self.ledger.close()

    def worker_options(self):
        return {'mode': 'kimi_mock', 'stream': False}

    def gate(self, request, session_id, request_id):
        key = (session_id, request_id)
        generation = self.generations.get(key, 0) + 1
        self.generations[key] = generation
        return RequestGate(request, budget=1,
                           forwarding=lambda body, wire: self.forward(body, wire, session_id, request_id, generation))

    def forward(self, body, wire, session_id, request_id, generation=1):
        if len(wire) > BODY_LIMIT or body.get('reasoning_effort') != 'low' or body.get('max_completion_tokens') != COMPLETION_LIMIT or body.get('model') != 'kimi-k3' or body.get('stream') is not False:
            raise ForwardingError('request_too_large' if len(wire) > BODY_LIMIT else 'request_not_admitted')
        self.last_forwarder_timings = {}
        with measure(self.last_forwarder_timings, 'accounting_reservation_seconds'):
            identity = self.ledger.reserve(session_id, request_id, generation, len(wire))
            self.ledger.dispatch(identity)
        result = None
        try:
            with tempfile.TemporaryDirectory(prefix='learning-os-kimi-mock-forwarder-') as home:
                home = Path(home)
                # Generated synthetic fixture only. Never point Hermes at a real profile.
                profile = home / 'profiles/learning-os'
                profile.mkdir(parents=True)
                (profile / '.env').write_text('KIMI_API_KEY=' + SYNTHETIC_KEY + '\n', encoding='utf-8')
                shutil.copyfile(self.target.ca_file, home / 'mock-ca.pem')
                payload = {'wire': wire.decode('utf-8'), 'expected': body, 'home': str(home),
                           'endpoint': self.target.url + '/chat/completions', 'port': self.target.port}
                with measure(self.last_forwarder_timings, 'forwarder_process_seconds'):
                    child = self.invoke_forwarder([str(self.python), '-I', '-S', '-B', '-X', 'utf8',
                                            str(PROJECT / 'learning_os/surface/kimi_forwarder.py'), str(self.source),
                                            str(self.dependencies), str(PROJECT), str(home)],
                                           input=json.dumps(payload), capture_output=True, text=True, encoding='utf-8',
                                           env=isolated_env(home), cwd=home, timeout=15)
                try:
                    result = json.loads(child.stdout)
                except ValueError:
                    raise ForwardingError('provider_unavailable') from None
                self.last_forwarder_timings.update({'child_' + k:v for k,v in result.get('timings',{}).items()
                    if k in {'total_seconds','connect_seconds','tls_seconds','write_headers_seconds','write_body_seconds',
                    'response_headers_seconds','response_body_seconds','response_validation_seconds'} and type(v) in (int,float) and 0 <= v < 3600})
                # Only fixed diagnostics, no exception/header/provider prose to operator output.
                self.last_forwarder = {key: result.get(key) for key in ('code', 'guard_events', 'wire_bytes') if key in result}
                if result.get('guard_events') or child.returncode:
                    raise ForwardingError('mock_only_boundary')
                if result.get('code') == 'rate_limited':
                    self.ledger.rate_limited(identity, result.get('retry_after', 60))
                    raise ForwardingError('rate_limited')
                if 'usage' in result:
                    with measure(self.last_forwarder_timings, 'accounting_settlement_seconds'): self.ledger.settle(identity, result['usage'])
                if result.get('code') != 'ok':
                    raise ForwardingError(result.get('code'))
                return result['response']
        except subprocess.TimeoutExpired:
            self.ledger.unresolved(identity, 'provider_timeout')
            raise ForwardingError('provider_timeout') from None
        except Exception as error:
            code = error.code if isinstance(error, ForwardingError) else 'provider_unavailable'
            self.ledger.unresolved(identity, code)
            raise ForwardingError(code) from None

    def invoke_forwarder(self, *args, **kwargs):
        return subprocess.run(*args, **kwargs)


class OwnedMockForwardingRuntime(MockForwardingRuntime):
    """Same certified agent and forwarding path; owns both sets of child handles."""
    def invoke_worker(self, *args, **kwargs):
        from learning_os.surface.process_tree import owned_run
        return owned_run(*args, **kwargs)

    def invoke_forwarder(self, *args, **kwargs):
        from learning_os.surface.process_tree import owned_run
        return owned_run(*args, **kwargs)
