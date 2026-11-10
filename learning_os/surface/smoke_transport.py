"""Single smoke operation over the existing gate, worker and HTTPS forwarder."""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

from learning_os.surface.live_transport import MockForwardingRuntime, installed_sanitizer, k3_request, SYNTHETIC_KEY
from learning_os.surface.session import InstalledRuntime, isolated_env
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.projection import PROJECT
from learning_os.surface.usage import UsageLedger, ForwardingError
from learning_os.surface.smoke_authorization import SmokeAuthorization, ENDPOINT, OUTPUT_LIMIT, billing_preflight
from learning_os.surface.smoke_diagnostics import safe_forwarder_diagnostics
from learning_os.surface.timeout_policy import K3_LOW_TIMEOUTS, offline_caps


class _SmokePermit:
    def __init__(self, fingerprints):
        self.fingerprints = fingerprints


class _OfflineSmokePermit:
    """Private test capability; not available from the production launcher."""
    pass


class SmokeRuntime(MockForwardingRuntime):
    mode = 'kimi_forwarding_smoke'

    def __init__(self, source, python, dependencies, journal, permit, *, mock=None, clock=None, timeout_caps=None):
        if type(permit) not in (_SmokePermit, _OfflineSmokePermit) or (type(permit) is _SmokePermit and mock is not None):
            raise ForwardingError('authorization_missing')
        if (timeout_caps is not None or clock is not None) and type(permit) is not _OfflineSmokePermit:
            raise ForwardingError('request_not_admitted')
        from learning_os.surface.live_transport import MockTarget
        if type(permit) is _OfflineSmokePermit and not isinstance(mock, MockTarget):
            raise ForwardingError('mock_only_boundary')
        self.timeouts = offline_caps(timeout_caps) if timeout_caps is not None else K3_LOW_TIMEOUTS
        self.timeout_caps = dict(timeout_caps) if timeout_caps is not None else None
        self.worker_timeout = self.timeouts.worker
        InstalledRuntime.__init__(self, source, python, dependencies)
        self.permit, self.target = permit, mock
        self.journal = Path(journal).absolute()
        if self.journal.resolve() != self.journal or any(part.lower() in ('profiles', '.hermes') for part in self.journal.parts):
            raise ForwardingError('request_not_admitted')
        self.clock_options = {'clock': clock} if clock else {}
        self.ledger = UsageLedger(self.journal, reservation_rule=lambda size: billing_preflight(size, acknowledged=True, **self.clock_options),
                                  completion_limit=OUTPUT_LIMIT, **self.clock_options)
        self.sanitizer = installed_sanitizer(source)
        self.last_forwarder = {}
        self.used = False
        self.armed = False
        self.forward_used = False

    def arm(self, plan, confirmation):
        # Reject size/pricing assumptions before creating authority or reading keys.
        billing_preflight(len(json.dumps(plan, ensure_ascii=False).encode()), acknowledged=True, **self.clock_options)
        auth = self.authorization()
        try:
            fingerprint = self.permit.fingerprints['application'] if type(self.permit) is _SmokePermit else '0' * 64
            auth.authorize(plan, fingerprint, confirmation)
            self.armed = True
        finally:
            auth.close()

    def authorization(self):
        return SmokeAuthorization(self.journal)

    def forwarding_options(self):
        return {}

    def project_request(self, request):
        value = k3_request(request, self.sanitizer)
        value['max_completion_tokens'] = OUTPUT_LIMIT
        return value

    def worker_options(self):
        return {'mode': 'kimi_smoke', 'stream': False, **({'timeout_caps': self.timeout_caps} if self.timeout_caps is not None else {})}

    def run(self, *args, **kwargs):
        try:
            return super().run(*args, **kwargs)
        except subprocess.TimeoutExpired:
            # Gate teardown drains the bounded forwarding callback first. Never
            # retry, discard partial worker output, and retain uncertain spending.
            known = self.last_forwarder
            self.last_forwarder = safe_forwarder_diagnostics({**known, 'code': 'provider_timeout',
                'stage': 'worker_process_timeout', 'timeout_kind': 'process',
                'dispatch_evidence': 'response_received' if known.get('http_status') else 'indeterminate'})
            for row in self.ledger.records():
                if row['status'] == 'dispatched':
                    self.ledger.unresolved(row['id'], 'provider_timeout')
            raise ForwardingError('provider_timeout') from None

    def gate(self, request, session_id, request_id):
        if not self.armed or self.used:
            raise ForwardingError('authorization_spent')
        self.used = True  # policy repair cannot generate a second worker/request
        return RequestGate(request, budget=1, forwarding=lambda body, wire: self.forward(body, wire, session_id, request_id))

    def forward(self, body, wire, session_id, request_id, generation=1):
        if not self.armed or self.forward_used:
            raise ForwardingError('authorization_spent')
        self.forward_used = True
        if body.get('reasoning_effort') != 'low' or body.get('max_completion_tokens') != OUTPUT_LIMIT or body.get('model') != 'kimi-k3' or body.get('stream') is not False:
            raise ForwardingError('request_not_admitted')
        billing_preflight(len(wire), acknowledged=True, **self.clock_options)
        identity = self.ledger.reserve(session_id, request_id, 1, len(wire))
        auth = self.authorization()
        try:
            auth.commit(body, wire, identity)
            self.ledger.dispatch(identity)
            with tempfile.TemporaryDirectory(prefix='learning-os-smoke-forwarder-') as folder:
                home = Path(folder)
                payload = {'wire': wire.decode(), 'expected': body, 'home': str(home), 'endpoint': ENDPOINT,
                           'mode': 'smoke_mock' if self.target else 'smoke_real', 'journal': str(self.journal),
                           'reservation': identity}
                payload.update(self.forwarding_options())
                if self.target:
                    profile = home / 'profiles/learning-os'
                    profile.mkdir(parents=True)
                    (profile / '.env').write_text('KIMI_API_KEY=' + SYNTHETIC_KEY + '\n', encoding='utf-8')
                    shutil.copyfile(self.target.ca_file, home / 'mock-ca.pem')
                    payload['mock_port'] = self.target.port
                    if self.clock_options:
                        payload['offline_price_time'] = self.clock_options['clock']()
                    if self.timeout_caps is not None:
                        payload['timeout_caps'] = self.timeout_caps
                child = subprocess.run([str(self.python), '-I', '-S', '-B', '-X', 'utf8',
                                        str(PROJECT / 'learning_os/surface/kimi_forwarder.py'), str(self.source),
                                        str(self.dependencies), str(PROJECT), str(home)],
                                       input=json.dumps(payload), capture_output=True, text=True, encoding='utf-8',
                                       env=isolated_env(home), cwd=home, timeout=self.timeouts.forwarder)
                if child.returncode:
                    self.last_forwarder = {'code': 'provider_unavailable', 'stage': 'forwarder_process_failed',
                                           'dispatch_evidence': 'indeterminate', 'process_exit_code': child.returncode}
                    raise ForwardingError('provider_unavailable')
                result = json.loads(child.stdout)
                self.last_forwarder = safe_forwarder_diagnostics({**result, 'process_exit_code': child.returncode})
                if child.returncode or result.get('guard_events'):
                    raise ForwardingError('request_not_admitted')
                if result.get('code') == 'rate_limited':
                    self.ledger.rate_limited(identity, result.get('retry_after', 60))
                    raise ForwardingError('rate_limited')
                if 'usage' in result:
                    self.ledger.settle(identity, result['usage'])
                if result.get('code') != 'ok':
                    raise ForwardingError(result.get('code'))
                return result['response']
        except Exception as error:
            if isinstance(error, subprocess.TimeoutExpired):
                # The child may already have dispatched. Discard partial stdout/stderr.
                self.last_forwarder = {'code': 'provider_timeout', 'stage': 'forwarder_process_timeout',
                                       'timeout_kind': 'process', 'dispatch_evidence': 'indeterminate'}
            elif not self.last_forwarder:
                self.last_forwarder = {'code': 'provider_unavailable', 'stage': 'forwarder_process_failed',
                                       'dispatch_evidence': 'indeterminate'}
            self.ledger.unresolved(identity, 'provider_timeout' if isinstance(error, subprocess.TimeoutExpired) else getattr(error, 'code', 'provider_unavailable'))
            raise ForwardingError('provider_timeout' if isinstance(error, subprocess.TimeoutExpired) else getattr(error, 'code', 'provider_unavailable')) from None
        finally:
            auth.close()
