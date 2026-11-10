import copy
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.live_transport import k3_request, MockTarget
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.usage import ForwardingError
from learning_os.harness.policy import Harness
from learning_os.harness.contracts import ponder_target
from learning_os.surface.projection import build_request
from tests.learning_os.test_harness import FIXTURE
from learning_os.surface.kimi_forwarder import ForwarderGuard
from learning_os.hermes.harness_plugin.adapter import Adapter, _MockSurfaceBinding
from learning_os.harness.policy import PolicyError


class ProjectionBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.h = Harness(Path(self.temp.name) / 'core.db')
        self.h.begin(ponder_target(), 's')
        self.h.submit('s', 'a', json.dumps(FIXTURE['initial']))

    def tearDown(self):
        self.h.close()
        self.temp.cleanup()

    def request(self):
        return k3_request(build_request(self.h, 's', learner_production=FIXTURE['initial']['production']), lambda tools: tools)

    def test_approved_request_fits_without_losing_instructions_state_or_schema(self):
        request = self.request()
        self.assertLessEqual(len(json.dumps(request, ensure_ascii=False).encode()), 4096)
        self.assertEqual(len(request['messages']), 3)
        self.assertEqual(request['tools'][0]['function']['name'], 'learning_os_tutor_turn')
        self.assertEqual(json.loads(request['messages'][1]['content'])['failed'], ['two_theta_deg'])

    def test_explicit_low_completion_limit_and_no_incompatible_parameters(self):
        request = self.request()
        self.assertEqual(request['reasoning_effort'], 'low')
        self.assertEqual(request['max_completion_tokens'], 2048)
        self.assertIs(request['stream'], False)
        for field in ('thinking', 'temperature', 'max_tokens', 'extra_body', 'top_p'):
            self.assertNotIn(field, request)

    def test_source_gold_verifier_and_mastery_are_not_added(self):
        wire = json.dumps(self.request())
        for private in ('0.2087', '21.68', '43.36', 'tolerance', 'eligible', 'slots'):
            self.assertNotIn(private, wire)

    def test_forwarding_gate_denies_effort_missing_high_max_streaming_and_extra_fields(self):
        request = self.request()
        gate = RequestGate(request, forwarding=lambda *_: {}, budget=1)
        try:
            for patch in ({'reasoning_effort': 'high'}, {'reasoning_effort': 'max'}, {'stream': True},
                          {'max_completion_tokens': 4096}, {'extra_body': {'thinking': {'type': 'enabled'}}}):
                dirty = {**request, **patch}
                with self.assertRaises(PermissionError):
                    gate.admit(dirty, gate.token)
            dirty = copy.deepcopy(request)
            dirty.pop('reasoning_effort')
            with self.assertRaises(PermissionError):
                gate.admit(dirty, gate.token)
            self.assertEqual(gate.calls, [])
        finally:
            gate.server.server_close()

    def test_real_endpoints_http_redirect_urls_and_foreign_origins_refused(self):
        for url in ('https://api.moonshot.ai/v1', 'https://api.kimi.com/coding',
                    'http://127.0.0.1:123/v1', 'https://user@127.0.0.1:123/v1',
                    'https://127.0.0.1:123/v1?redirect=secret'):
            with self.assertRaises(ForwardingError):
                MockTarget(url, Path(self.temp.name) / 'ca.pem')

    def test_mock_binding_requires_private_host_capability_not_tool_fields(self):
        for forged in (None, {}, {'offline_test_mode': True}, {'gate_a_passed': True}):
            with self.subTest(forged=forged), self.assertRaises(PolicyError):
                Adapter().bind_surface(self.h, 's', 'logical', self.request(), lambda: None, 'admission', binding=forged)

    def test_mock_binding_does_not_enable_native_cli_or_offline_test_flag(self):
        adapter = Adapter()
        adapter.bind_surface(self.h, 's', 'logical', self.request(), lambda: None, 'admission', binding=_MockSurfaceBinding())
        self.assertFalse(adapter.offline_test_mode)
        with self.assertRaises(PolicyError):
            adapter.activate_native_cli()
        self.assertEqual(adapter.handle({}, session_id='s')['error'], 'missing_runtime_authorization')

    def test_offline_certificate_cannot_activate_mock_forwarding_surface(self):
        from learning_os.surface.server import LocalSurface, _CertifiedPermit
        from types import SimpleNamespace
        with self.assertRaises(RuntimeError):
            LocalSurface(SimpleNamespace(runtime=SimpleNamespace(mode='kimi_forwarding_mock')), _CertifiedPermit({}))


class ForwarderGuardTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name).resolve()
        self.guard = ForwarderGuard(self.home, self.home / 'source', self.home / 'deps', self.home / 'project', 12345)

    def tearDown(self):
        self.temp.cleanup()

    def test_foreign_dns_and_all_other_connections_denied(self):
        for event, args in (('socket.getaddrinfo', ('api.moonshot.ai', 443)),
                            ('socket.connect', (object(), ('192.0.2.1', 443))),
                            ('socket.connect', (object(), ('127.0.0.1', 12346)))):
            with self.assertRaises(PermissionError):
                self.guard.audit(event, args)
        self.guard.audit('socket.getaddrinfo', ('127.0.0.1', 12345))
        self.guard.audit('socket.connect', (object(), ('127.0.0.1', 12345)))

    def test_synthetic_profile_only_and_no_other_secret_reads(self):
        self.guard.audit('open', (str(self.home / 'profiles/learning-os/.env'), 'r', 0))
        for path in (self.home / 'other/.env', self.home.parent / 'profiles/learning-os/.env', self.home / 'auth.json'):
            with self.assertRaises(PermissionError):
                self.guard.audit('open', (str(path), 'r', 0))

    def test_process_udp_and_external_writes_denied(self):
        for event in ('subprocess.Popen', 'os.system', 'os.exec', 'os.posix_spawn', 'socket.sendto'):
            with self.assertRaises(PermissionError):
                self.guard.audit(event, ())
        with self.assertRaises(PermissionError):
            self.guard.audit('open', (str(self.home.parent / 'forbidden.txt'), 'w', 0))

    def test_path_traversal_cannot_authorize_foreign_profile(self):
        # Resolving an outside-root secret cannot gain the home-file exception.
        with self.assertRaises(PermissionError):
            self.guard.audit('open', (str(self.home / 'profiles/learning-os/../../../outside/.env'), 'r', 0))
