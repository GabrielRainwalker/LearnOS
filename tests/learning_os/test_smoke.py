import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.smoke_authorization import SmokeAuthorization, billing_preflight as real_billing_preflight, CONFIRMATION, ENDPOINT
from tests.learning_os.offline_clock import price_clock
from learning_os.surface.kimi_forwarder import load_smoke_key, SmokeGuard
from learning_os.surface.usage import ForwardingError, UsageLedger
from learning_os.surface.smoke_transport import SmokeRuntime, _OfflineSmokePermit
from learning_os.surface.server import LocalSurface, _AcceptancePermit
from learning_os.surface.smoke_diagnostics import safe_forwarder_diagnostics, timeout_result, smoke_failure_details
from learning_os.surface.timeout_policy import K3_LOW_TIMEOUTS, offline_caps


def billing_preflight(size, *, acknowledged=False, clock=price_clock):
    # Date-independent synthetic cases; explicit stale clocks still reach the
    # original production expiry predicate unchanged.
    return real_billing_preflight(size, acknowledged=acknowledged, clock=clock)


class SmokeUnitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        self.auth = SmokeAuthorization(self.home / 'surface.db')
        self.plan = {'model': 'kimi-k3'}
        self.wire = json.dumps(self.plan).encode()

    def tearDown(self):
        self.auth.close()
        self.temp.cleanup()

    def authorize(self):
        self.auth.authorize(self.plan, '0' * 64, CONFIRMATION)

    def test_confirmation_is_explicit_and_exact(self):
        for text in ('', 'yes', CONFIRMATION.lower()):
            with self.assertRaises(ForwardingError):
                self.auth.authorize(self.plan, '0' * 64, text)
        self.authorize()

    def test_duplicate_authorization_is_permanently_denied(self):
        self.authorize()
        with self.assertRaises(ForwardingError):
            self.authorize()
        self.auth.close()
        self.auth = SmokeAuthorization(self.home / 'surface.db')
        with self.assertRaises(ForwardingError):
            self.authorize()

    def test_authority_consume_once_and_crash_restart(self):
        self.authorize()
        self.auth.commit(self.plan, self.wire, 'r')
        self.auth.consume(self.plan, self.wire, 'r')
        self.auth.close()
        self.auth = SmokeAuthorization(self.home / 'surface.db')
        with self.assertRaises(ForwardingError):
            self.auth.consume(self.plan, self.wire, 'r')
        with self.assertRaises(ForwardingError):
            self.auth.commit(self.plan, self.wire, 'r')

    def test_missing_out_of_order_or_changed_ticket_denied(self):
        with self.assertRaises(ForwardingError):
            self.auth.consume(self.plan, self.wire, 'r')
        self.authorize()
        with self.assertRaises(ForwardingError):
            self.auth.commit({'model': 'wrong'}, self.wire, 'r')
        self.auth.commit(self.plan, self.wire, 'r')
        for plan, wire, identity in (({}, self.wire, 'r'), (self.plan, b'changed', 'r'), (self.plan, self.wire, 'stale')):
            with self.assertRaises(ForwardingError):
                self.auth.consume(plan, wire, identity)

    def test_budget_risk_ack_is_required(self):
        with self.assertRaises(ForwardingError):
            billing_preflight(2166)
        self.assertEqual(billing_preflight(2560, acknowledged=True), 47616)
        self.assertLess(billing_preflight(2166, acknowledged=True), 50000)

    def test_stale_pricing_or_oversize_fail_before_dispatch(self):
        for size in (True, 0, 2561):
            with self.assertRaises(ForwardingError):
                billing_preflight(size, acknowledged=True)
        with self.assertRaises(ForwardingError):
            billing_preflight(2166, acknowledged=True, clock=lambda: 1)

    def test_loader_only_exact_env_key_no_interpolation(self):
        path = self.home / '.env'
        path.write_text('OTHER_KEY=ignored\nKIMI_API_KEY="SYNTHETIC_TEST_KEY_123"\n')
        self.assertEqual(load_smoke_key(path), 'SYNTHETIC_TEST_KEY_123')

    def test_loader_missing_duplicate_multiline_and_shell_syntax_denied(self):
        path = self.home / '.env'
        for text in ('OTHER_KEY=abc', 'KIMI_API_KEY=abc', 'KIMI_API_KEY=$(echo key)',
                     'KIMI_API_KEY=synthetic_123\nKIMI_API_KEY=synthetic_456', 'KIMI_API_KEY="synthetic\nmultiline"'):
            path.write_text(text)
            with self.assertRaises(ForwardingError) as error:
                load_smoke_key(path)
            self.assertEqual(str(error.exception), 'credential_unavailable')

    def guard(self):
        return SmokeGuard(self.home, self.home / 'installed', self.home / 'deps', self.home,
                          {'mode': 'smoke_mock', 'mock_port': 12345, 'journal': str(self.home / 'surface.db')})

    def test_profile_denied_until_authorization_and_never_writable(self):
        guard = self.guard()
        for mode in ('r', 'w'):
            with self.assertRaises(PermissionError):
                guard.audit('open', (str(guard.credential), mode, 0))
        guard.credential_enabled = True
        guard.audit('open', (str(guard.credential), 'r', 0))
        with self.assertRaises(PermissionError):
            guard.audit('open', (str(guard.credential), 'w', 0))

    def test_other_profiles_and_credentials_are_denied(self):
        guard = self.guard()
        for name in ('profiles/default/.env', 'profiles/learning-os/auth.json', 'foreign/.env'):
            with self.assertRaises(PermissionError):
                guard.audit('open', (str(self.home / name), 'r', 0))

    def test_connect_requires_approved_resolution_and_only_once(self):
        guard = self.guard()
        with self.assertRaises(PermissionError):
            guard.audit('socket.connect', (None, ('127.0.0.1', 12345)))
        guard.addresses.add(('127.0.0.1', 12345))
        guard.audit('socket.connect', (None, ('127.0.0.1', 12345)))
        with self.assertRaises(PermissionError):
            guard.audit('socket.connect', (None, ('127.0.0.1', 12345)))

    def test_offline_permit_cannot_select_real_transport(self):
        with self.assertRaises(ForwardingError):
            SmokeRuntime('.', '.', '.', self.home / 'surface.db', _OfflineSmokePermit())

    def test_smoke_can_never_activate_browser(self):
        class Runtime:
            mode = 'kimi_forwarding_smoke'
        class Session:
            runtime = Runtime()
        with self.assertRaisesRegex(RuntimeError, 'live_learner_activation_disabled'):
            LocalSurface(Session(), _AcceptancePermit())

    def test_ledger_keeps_reservation_and_output_limit_after_uncertain_failure(self):
        ledger = UsageLedger(self.home / 'surface.db', reservation_rule=lambda n: billing_preflight(n, acknowledged=True), completion_limit=1024)
        try:
            identity = ledger.reserve('s', 'r', 1, 2166)
            ledger.dispatch(identity)
            with self.assertRaises(ForwardingError):
                ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 1025})
            self.assertEqual(ledger.records()[0]['status'], 'unresolved')
            with self.assertRaises(ForwardingError):
                ledger.reserve('s', 'next', 1, 2166)
        finally:
            ledger.close()

    def test_forged_reports_and_missing_launch_flags_cannot_authorize_real(self):
        from types import SimpleNamespace
        from learning_os.surface.smoke_launcher import smoke
        from learning_os.surface.smoke_transport import _SmokePermit
        args = SimpleNamespace(authorize_real_smoke=False, acknowledge_application_bound=False)
        for permit in ({'gate_b_offline_passed': True}, _SmokePermit({})):
            with self.assertRaisesRegex(RuntimeError, 'real_smoke_not_authorized'):
                smoke(args, permit)

    def test_no_interactive_confirmation_cannot_read_profile(self):
        from types import SimpleNamespace
        from learning_os.surface.smoke_launcher import smoke
        from learning_os.surface.smoke_transport import _SmokePermit
        args = SimpleNamespace(authorize_real_smoke=True, acknowledge_application_bound=True)
        with patch('sys.stdin.isatty', return_value=False):
            with self.assertRaisesRegex(RuntimeError, 'interactive_authorization_required'):
                smoke(args, _SmokePermit({}))

    def test_dns_alternative_hosts_and_external_writes_are_denied(self):
        guard = self.guard()
        for event, args in (('socket.getaddrinfo', ('evil.example', 443)), ('socket.getaddrinfo', ('api.moonshot.ai', 80)),
                            ('subprocess.Popen', ('x',)), ('socket.sendto', (None, b'raw', ('127.0.0.1', 443))),
                            ('open', (str(self.home.parent / 'external-data'), 'w', 1))):
            with self.assertRaises(PermissionError):
                guard.audit(event, args)

    def test_diagnostics_never_reflect_private_text(self):
        private = 'SYNTHETIC_PRIVATE_KEY_AND_MODEL_CONTENT'
        result = safe_forwarder_diagnostics({'code': private, 'stage': private, 'timeout_kind': private,
            'dispatch_evidence': private, 'guard_events': [private, 'dns_denied'],
            'http_status': private, 'wire_bytes': private, 'exception': private,
            'response': private, 'stderr': private, 'usage': private})
        self.assertEqual(result, {'guard_events': ['dns_denied']})
        self.assertNotIn(private, json.dumps(result))

    def test_diagnostics_require_bounded_integers_and_fixed_enums(self):
        self.assertEqual(safe_forwarder_diagnostics({'http_status': True, 'wire_bytes': 4097}), {})
        self.assertEqual(safe_forwarder_diagnostics({'http_status': 200, 'wire_bytes': 2166, 'process_exit_code': 0}),
                         {'http_status': 200, 'wire_bytes': 2166, 'process_exit_code': 0})

    def test_timeout_evidence_does_not_equate_null_status_with_no_dispatch(self):
        for kind in ('read', 'write', 'process', 'other'):
            result = timeout_result({'stage': 'http_exchange'}, kind)
            self.assertEqual(result['dispatch_evidence'], 'indeterminate')
        for kind in ('connect', 'pool'):
            self.assertEqual(timeout_result({}, kind)['dispatch_evidence'], 'not_sent')
        result = timeout_result({'stage': 'response_body', 'http_status': 200}, 'read')
        self.assertEqual(result['http_status'], 200)
        self.assertEqual(result['dispatch_evidence'], 'response_received')

    def test_operator_summary_retains_only_allowlisted_failure_reason(self):
        self.assertEqual(smoke_failure_details({'status': 'withheld', 'reason': 'provider_timeout'},
                                              {'code': 'provider_timeout', 'stage': 'http_exchange'}),
                         {'failure_reason': 'provider_timeout',
                          'forwarder': {'code': 'provider_timeout', 'stage': 'http_exchange'}})
        result = smoke_failure_details({'reason': 'SYNTHETIC_PRIVATE'}, {'stderr': 'SYNTHETIC_PRIVATE'})
        self.assertEqual(result, {'failure_reason': None, 'forwarder': {}})

    def test_launcher_persists_operator_result_even_when_withheld(self):
        from types import SimpleNamespace
        from learning_os.surface.smoke_launcher import main
        args = SimpleNamespace(enable_offline_surface=False, authorize_real_smoke=True,
                               acknowledge_application_bound=True, report=self.home / 'report.json')
        summary = {'harness_accepted': False, 'outcome': 'withheld',
                   **smoke_failure_details({'reason': 'provider_timeout'},
                                          {'code': 'provider_timeout', 'stage': 'response_body', 'http_status': 200})}
        # Launcher persistence only; integration tests exercise the actual agent.
        with patch('learning_os.surface.smoke_launcher.parser') as parser, \
                patch('learning_os.surface.smoke_launcher.certify_smoke', return_value=(object(), {'gate_b_offline_passed': True})), \
                patch('learning_os.surface.smoke_launcher.smoke', return_value=summary), patch('builtins.print'):
            parser.return_value.parse_args.return_value = args
            self.assertEqual(main(), 1)
        self.assertEqual(json.loads(args.report.read_text())['smoke_result'], summary)

    def test_production_timeouts_separate_generation_and_nested_deadlines(self):
        t = K3_LOW_TIMEOUTS
        self.assertEqual((t.connect, t.write, t.headers, t.body, t.pool), (10, 10, 120, 15, 1))
        self.assertLess(t.connect+t.write+t.headers+t.body+t.pool, t.forwarder)
        self.assertLess(t.forwarder, t.gate)
        self.assertLess(t.gate, t.agent)
        self.assertLess(t.agent, t.worker)

    def test_mock_timeout_caps_cannot_expand_or_disable_limits(self):
        for caps in ({'headers': 121}, {'body': 0}, {'worker': True}, {'headers': float('nan')},
                     {'headers': float('inf')}, {'unexpected': 1}, {'headers': '120'}):
            with self.assertRaises(ForwardingError):
                offline_caps(caps)
        self.assertEqual(offline_caps({'headers': 3}).headers, 3)

    def test_real_permit_cannot_inject_timeout_caps(self):
        from learning_os.surface.smoke_transport import _SmokePermit
        with self.assertRaises(ForwardingError):
            SmokeRuntime('.', '.', '.', self.home/'surface.db', _SmokePermit({}), timeout_caps={'headers': 3})

    def test_latency_budgets_do_not_change_reservation_or_output_limit(self):
        from learning_os.surface.smoke_authorization import OUTPUT_LIMIT
        self.assertEqual(OUTPUT_LIMIT, 1024)
        self.assertEqual(billing_preflight(2166, acknowledged=True), 44070)
        self.assertEqual(billing_preflight(2560, acknowledged=True), 47616)

    def test_timeout_diagnostics_identify_connection_write_header_body_and_pool(self):
        for kind, stage in (('connect','connect_wait'), ('write','request_write'),
                            ('pool','pool_wait'), ('read','response_header_wait')):
            self.assertEqual(timeout_result({}, kind)['stage'], stage)
        result = timeout_result({'http_status': 200}, 'read')
        self.assertEqual(result['stage'], 'response_body')
        self.assertEqual(result['dispatch_evidence'], 'response_received')

    def test_dead_worker_delivery_keeps_denial_and_never_retries_or_prints_exception(self):
        import io
        from contextlib import redirect_stderr
        from learning_os.surface.model_gate import RequestGate
        def failed(_body, _wire):
            raise ForwardingError('provider_timeout')
        body = {'closed': True}
        with RequestGate(body, forwarding=failed) as gate:
            handler = object.__new__(gate.server.RequestHandlerClass)
            wire = json.dumps(body).encode()
            handler.headers = {'Content-Length': str(len(wire)), 'X-Learning-OS-Admission': gate.token}
            handler.path = '/v1/chat/completions'
            handler.rfile = io.BytesIO(wire)
            handler.send_response = lambda *_: None
            handler.send_header = lambda *_: None
            def disconnected():
                raise ConnectionResetError('SYNTHETIC_PRIVATE_EXCEPTION')
            handler.end_headers = disconnected
            stderr = io.StringIO()
            with redirect_stderr(stderr):
                handler.do_POST()
            self.assertEqual(gate.failures, ['provider_timeout'])
            self.assertEqual(len(gate.calls), 1)
            self.assertEqual(gate.delivery_failures, ['worker_disconnected'])
            self.assertEqual(stderr.getvalue(), '')
