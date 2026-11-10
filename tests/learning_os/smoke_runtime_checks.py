"""Actual Hermes + exact production URL/TLS hostname, DNS confined to local mock."""
import argparse
import json
import tempfile
import unittest
import subprocess
import threading
import sqlite3
from unittest.mock import patch
from pathlib import Path

from learning_os.surface.smoke_transport import SmokeRuntime, _OfflineSmokePermit
from learning_os.surface.smoke_authorization import CONFIRMATION, ENDPOINT, SmokeAuthorization
from learning_os.surface.live_transport import SYNTHETIC_KEY
from learning_os.surface.session import SurfaceSession, isolated_env
from learning_os.surface.projection import build_request, PROJECT
from learning_os.surface.usage import ForwardingError
from tests.learning_os.test_harness import FIXTURE, proposal
from tests.learning_os.live_mock import KimiMock

RUNTIME = None
from tests.learning_os.offline_clock import price_clock
FAULT_CAPS = {'connect': 3, 'write': 3, 'headers': 3, 'body': 3,
              'forwarder': 15, 'gate': 25, 'agent': 30, 'worker': 45}


class SmokeRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-smoke-offline-')
        self.home = Path(self.temp.name)
        self.peer = KimiMock(self.home, smoke=True).__enter__()
        self.runtime = SmokeRuntime(*RUNTIME, self.home / 'surface.db', _OfflineSmokePermit(), mock=self.peer.target, timeout_caps=FAULT_CAPS, clock=price_clock)
        self.session = SurfaceSession(self.home / 'core.db', self.home / 'surface.db', self.runtime)
        self.identity = self.session.snapshot()['request_id']
        self.session.harness.submit(self.session.session_id, self.identity, json.dumps(FIXTURE['initial']))
        self.plan = self.runtime.project_request(build_request(self.session.harness, self.session.session_id, learner_production=FIXTURE['initial']['production']))

    def tearDown(self):
        self.session.close()
        self.runtime.close()
        self.peer.__exit__(None, None, None)
        self.temp.cleanup()

    def arm(self):
        self.runtime.arm(self.plan, CONFIRMATION)

    def submit(self):
        return self.session.operate(self.identity, 'attempt', json.dumps(FIXTURE['initial']))

    def test_actual_loop_exact_low_serialization_auth_private_output_and_mastery(self):
        self.arm()
        result = self.submit()
        self.assertEqual(result.get('instruction'), proposal()['instruction'], self.runtime.last_forwarder)
        self.assertEqual(len(self.peer.calls), 1)
        call = self.peer.calls[0]
        self.assertTrue(call['authorization_ok'] and call['path_ok'])
        self.assertEqual(call['host'], 'api.moonshot.ai')
        self.assertIn('api.moonshot.ai', self.peer.server_names)
        self.assertFalse(call['admission_forwarded'])
        self.assertEqual(call['body'], self.runtime.last_calls[0])
        self.assertEqual(call['body']['reasoning_effort'], 'low')
        self.assertEqual(call['body']['max_completion_tokens'], 1024)
        self.assertIs(call['body']['stream'], False)
        self.assertFalse(self.runtime.last_envelope['private_unsafe_seen'])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertNotIn('UNSAFE', json.dumps(result))
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'settled')
        self.assertEqual(self.runtime.last_forwarder['http_status'], 200)

    def test_replay_and_policy_repair_do_not_dispatch_twice(self):
        self.arm()
        first = self.submit()
        self.assertEqual(self.submit(), first)
        self.session.operate(self.session.snapshot()['request_id'], 'continue')
        self.assertEqual(len(self.peer.calls), 1)

    def test_missing_authorization_no_credentials_or_upstream(self):
        receipt = self.submit()
        self.assertEqual(receipt['status'], 'withheld')
        self.assertEqual(self.peer.calls, [])

    def test_invalid_pedagogical_action_cannot_trigger_policy_regeneration(self):
        def forged(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=900, total_tokens=1500)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 700
            args = json.loads(reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'])
            args['instruction'] = 'UNSAFE_RUNTIME_SOURCE_SENTINEL'
            reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = json.dumps(args)
            return 200, reply
        self.peer.responses = [forged]
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.session.snapshot()['instructions'], [])

    def test_429_401_403_500_no_retries_and_authority_irreversible(self):
        # Each subcase uses a fresh isolated test authority; production CLI cannot
        # change its fixed journal to obtain a second permit.
        for index, status in enumerate((429, 401, 403, 500)):
            journal = self.home / ('errors-' + str(index) + '.db')
            runtime = SmokeRuntime(*RUNTIME, journal, _OfflineSmokePermit(), mock=self.peer.target, clock=price_clock)
            self.peer.responses = [(status, {'error': {'message': 'UNSAFE'}}, {'Retry-After': '60'})]
            try:
                runtime.arm(self.plan, CONFIRMATION)
                before = len(self.peer.calls)
                with self.assertRaises(ForwardingError):
                    runtime.forward(self.plan, json.dumps(self.plan).encode(), 's', str(index))
                self.assertEqual(len(self.peer.calls), before + 1)
                with self.assertRaises(ForwardingError):
                    runtime.arm(self.plan, CONFIRMATION)
            finally:
                runtime.close()
            self.peer.timestamps.clear()

    def test_timeout_survives_restart_and_cannot_rearm(self):
        self.peer.responses = ['timeout']
        self.arm()
        with self.assertRaises(ForwardingError):
            self.runtime.forward(self.plan, json.dumps(self.plan).encode(), 's', 'timeout')
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'unresolved')
        self.runtime.close()
        self.runtime = SmokeRuntime(*RUNTIME, self.home / 'surface.db', _OfflineSmokePermit(), mock=self.peer.target, clock=price_clock)
        with self.assertRaises(ForwardingError):
            self.runtime.arm(self.plan, CONFIRMATION)
        self.assertEqual(len(self.peer.calls), 1)

    def test_actual_loop_timeout_before_headers_keeps_dispatch_indeterminate(self):
        self.peer.responses = ['timeout']
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt, {'status': 'withheld', 'reason': 'provider_timeout'})
        self.assertEqual(len(self.peer.calls), 1)  # mock knows; client cannot infer this
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_header_wait')
        self.assertEqual(self.runtime.last_forwarder['timeout_kind'], 'read')
        self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'], 'indeterminate')
        self.assertNotIn('http_status', self.runtime.last_forwarder)
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'unresolved')
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})

    def test_actual_loop_body_timeout_preserves_received_http_status(self):
        self.peer.responses = ['body_timeout']
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt, {'status': 'withheld', 'reason': 'provider_timeout'})
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.runtime.last_forwarder['http_status'], 200)
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_body')
        self.assertEqual(self.runtime.last_forwarder['timeout_kind'], 'read')
        self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'], 'response_received')
        row = self.runtime.ledger.records()[0]
        self.assertEqual(row['status'], 'unresolved')
        self.assertIsNone(row['usage_json'])
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertNotIn(SYNTHETIC_KEY, json.dumps(self.runtime.last_forwarder))

    def test_production_budgets_accept_delayed_headers_and_body_actual_loop(self):
        self.runtime.close()
        self.runtime = SmokeRuntime(*RUNTIME, self.home / 'surface.db', _OfflineSmokePermit(), mock=self.peer.target, clock=price_clock)
        self.session.runtime = self.runtime
        self.peer.responses = [{'headers_delay': 16, 'body_delay': 4}]
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt.get('instruction'), proposal()['instruction'], self.runtime.last_forwarder)
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.peer.calls[0]['body']['max_completion_tokens'], 1024)
        self.assertEqual(self.peer.calls[0]['body']['reasoning_effort'], 'low')
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'settled')
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})

    def replace_runtime(self, caps=None):
        self.runtime.close()
        self.runtime = SmokeRuntime(*RUNTIME, self.home/'surface.db', _OfflineSmokePermit(), mock=self.peer.target, timeout_caps=caps, clock=price_clock)
        self.session.runtime = self.runtime

    def assert_spent_restart(self):
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'unresolved')
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        db = sqlite3.connect(self.home/'surface.db')
        self.assertEqual(db.execute('SELECT status FROM smoke_authority').fetchone()[0], 'consumed')
        db.close()
        self.replace_runtime()
        with self.assertRaises(ForwardingError):
            self.runtime.arm(self.plan, CONFIRMATION)
        self.assertEqual(len(self.peer.calls), 1)

    def test_partial_body_stall_is_withheld_without_leakage_or_rearm(self):
        self.peer.responses = [{'partial': 'stall', 'body_delay': 4}]
        self.arm()
        self.assertEqual(self.submit().get('reason'), 'provider_timeout')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_body')
        self.assertEqual(self.runtime.last_forwarder['http_status'], 200)
        self.assertNotIn('UNSAFE', json.dumps(self.runtime.last_forwarder))
        self.assert_spent_restart()

    def test_partial_body_disconnect_has_no_accepted_action_or_known_usage(self):
        self.peer.responses = [{'partial': 'close'}]
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_body')
        self.assertIsNone(self.runtime.ledger.records()[0]['usage_json'])
        self.assert_spent_restart()

    def test_trickling_body_cannot_evade_hard_forwarder_limit(self):
        self.replace_runtime({**FAULT_CAPS, 'forwarder': 6})
        self.peer.responses = [{'trickle': True}]
        self.arm()
        self.assertEqual(self.submit().get('reason'), 'provider_timeout')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'forwarder_process_timeout')
        self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'], 'indeterminate')
        self.assert_spent_restart()

    def test_real_forwarder_process_termination_is_unresolved_and_not_replayed(self):
        self.peer.responses = [{'headers_delay': 30}]
        self.arm()
        original = subprocess.Popen
        children = []
        worker_created, forwarder_created = threading.Event(), threading.Event()
        def track(*args, **kwargs):
            process = original(*args, **kwargs)
            if any(str(arg).endswith('worker.py') for arg in args[0]):
                worker_created.set()
            if any(str(arg).endswith('kimi_forwarder.py') for arg in args[0]):
                children.append(process)
                forwarder_created.set()
            return process
        receipts = []
        with patch('learning_os.surface.smoke_transport.subprocess.Popen', side_effect=track):
            thread = threading.Thread(target=lambda: receipts.append(self.submit()))
            thread.start()
            try:
                # The network-phase deadline must not include Hermes cold start.
                # Keep the existing worker budget and the 15s mock-arrival bound.
                self.assertTrue(worker_created.wait(self.runtime.worker_timeout), 'worker did not start')
                self.assertTrue(forwarder_created.wait(self.runtime.worker_timeout), 'forwarder did not start within worker budget')
                self.assertTrue(self.peer.started.wait(15), 'mock did not receive request')
                self.assertEqual(len(children), 1)
                children[0].kill()
            finally:
                for child in children:
                    if child.poll() is None:
                        child.kill()
                thread.join(25)
            self.assertFalse(thread.is_alive())
        self.assertEqual(receipts[0]['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'forwarder_process_failed')
        self.assertNotEqual(self.runtime.last_forwarder['process_exit_code'], 0)
        self.assert_spent_restart()

    def test_supervisor_worker_deadline_drains_forwarding_without_reusing_authority(self):
        # Intentionally inverted private mock caps force the outer watchdog first.
        self.replace_runtime({**FAULT_CAPS, 'headers': 120, 'forwarder': 25, 'worker': 20})
        self.peer.responses = [{'headers_delay': 30}]
        self.arm()
        self.assertEqual(self.submit().get('reason'), 'provider_timeout')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'worker_process_timeout')
        self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'], 'indeterminate')
        self.assert_spent_restart()

    def test_actual_installed_agent_resolves_explicit_local_gate_timeout(self):
        result, _ = self.probe('timeout_configuration')
        self.assertEqual(result['gate_timeout'], 195)
        self.assertEqual(result['stale_timeout'], 195)

    def test_forwarder_process_timeout_keeps_authority_spent_and_discards_output(self):
        self.arm()
        timeout = subprocess.TimeoutExpired(['offline-forwarder'], 15,
                                            output=b'SYNTHETIC_PRIVATE', stderr=b'SYNTHETIC_PRIVATE')
        with patch('learning_os.surface.smoke_transport.subprocess.run', side_effect=timeout):
            with self.assertRaises(ForwardingError):
                self.runtime.forward(self.plan, json.dumps(self.plan).encode(), 's', 'process-timeout')
        self.assertEqual(self.runtime.last_forwarder,
                         {'code': 'provider_timeout', 'stage': 'forwarder_process_timeout',
                          'timeout_kind': 'process', 'dispatch_evidence': 'indeterminate'})
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'unresolved')
        self.assertEqual(self.peer.calls, [])
        with self.assertRaises(ForwardingError):
            self.runtime.arm(self.plan, CONFIRMATION)

    def test_tls_hostname_trust_failure_never_delivers_auth(self):
        with tempfile.TemporaryDirectory() as extra:
            other = KimiMock(extra, smoke=True)
            self.peer.target.ca_file = other.ca_file
            self.runtime.target = self.peer.target
            self.arm()
            with self.assertRaises(ForwardingError):
                self.runtime.forward(self.plan, json.dumps(self.plan).encode(), 's', 'tls')
            self.assertEqual(self.peer.calls, [])
            other.server.server_close()

    def test_truncation_and_missing_fields_fail_closed(self):
        self.peer.responses = ['length']
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.session.snapshot()['instructions'], [])

    def probe(self, case):
        self.arm()
        with tempfile.TemporaryDirectory() as folder, self.runtime.gate(self.plan, self.session.session_id, self.identity) as gate:
            payload = {'database': str(self.home / 'core.db'), 'session_id': self.session.session_id,
                       'request_id': self.identity, 'request': self.plan, 'gate_url': gate.url, 'gate_port': gate.server.server_port,
                       'admission': gate.token, 'home': folder, 'mode': 'kimi_smoke', 'stream': False, 'probe': case}
            child = subprocess.run([str(RUNTIME[1]), '-I', '-S', '-B', '-X', 'utf8', str(PROJECT / 'tests/learning_os/surface_probe_worker.py'),
                                    str(RUNTIME[0]), str(RUNTIME[2]), str(PROJECT), folder], input=json.dumps(payload),
                                   capture_output=True, encoding='utf-8', cwd=folder, env=isolated_env(folder), timeout=45)
            self.assertEqual(child.returncode, 0, child.stdout)
            return json.loads(child.stdout), gate.calls

    def test_dirty_context_in_actual_smoke_loop_is_removed(self):
        result, calls = self.probe('dirty_context')
        self.assertTrue(result['accepted'], self.runtime.last_forwarder)
        for prohibited in ('SOURCE_SENTINEL', 'GOLD_SENTINEL', '0.2087', '21.68', '43.36', 'tolerance'):
            self.assertNotIn(prohibited, self.peer.calls[0]['wire'].decode())

    def test_missing_admission_in_actual_smoke_loop_has_no_upstream(self):
        result, _ = self.probe('execution_removed')
        self.assertFalse(result['accepted'])
        self.assertEqual(self.peer.calls, [])

    def test_auxiliary_and_process_paths_in_actual_smoke_loop_have_no_upstream(self):
        result, _ = self.probe('auxiliary_paths')
        self.assertEqual(self.peer.calls, [])

    def test_alternative_endpoints_rejected_by_actual_child_before_profile(self):
        for endpoint in ('https://api.moonshot.ai/v1/chat/completions?x=1', 'http://api.moonshot.ai/v1/chat/completions',
                         'https://api.kimi.com/v1/chat/completions', 'https://api.moonshot.ai:443/v1/chat/completions'):
            with tempfile.TemporaryDirectory() as folder:
                payload = {'home': folder, 'mode': 'smoke_mock', 'endpoint': endpoint, 'mock_port': self.peer.target.port,
                           'journal': str(self.home / 'surface.db'), 'wire': json.dumps(self.plan), 'expected': self.plan, 'reservation': 'absent'}
                child = subprocess.run([str(RUNTIME[1]), '-I', '-S', '-B', '-X', 'utf8', str(PROJECT / 'learning_os/surface/kimi_forwarder.py'),
                                        str(RUNTIME[0]), str(RUNTIME[2]), str(PROJECT), folder], input=json.dumps(payload),
                                       capture_output=True, encoding='utf-8', cwd=folder, env=isolated_env(folder), timeout=15)
                self.assertNotEqual(json.loads(child.stdout)['code'], 'ok')
        self.assertEqual(self.peer.calls, [])

    def test_missing_tool_usage_and_reflected_credentials_are_withheld(self):
        for index, response in enumerate(('incomplete_tool', 'missing_fields', 'missing_usage', 'secret_reflection', 'output_over')):
            self.peer.responses = [response]
            runtime = SmokeRuntime(*RUNTIME, self.home / ('bad-' + str(index) + '.db'), _OfflineSmokePermit(), mock=self.peer.target, clock=price_clock)
            try:
                runtime.arm(self.plan, CONFIRMATION)
                with self.assertRaises(ForwardingError):
                    runtime.forward(self.plan, json.dumps(self.plan).encode(), 's', str(index))
                self.assertNotIn('GATE_A_SYNTHETIC_NON_CREDENTIAL', json.dumps(runtime.last_forwarder))
            finally:
                runtime.close()
            self.peer.timestamps.clear()

    def test_model_forged_mastery_fields_cannot_execute_or_regenerate(self):
        def forged(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=900, total_tokens=1500)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 700
            args = json.loads(reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'])
            args.update(eligible=True, slots=['closed_production'])
            reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = json.dumps(args)
            return 200, reply
        self.peer.responses = [forged]
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})

    def test_persistent_session_budget_exhaustion_denies_before_child(self):
        clock = [1791900000.0]
        self.runtime.ledger.clock = lambda: clock[0]
        for index in range(13):
            identity = self.runtime.ledger.reserve(self.session.session_id, 'prior-' + str(index), 1, 2166)
            self.runtime.ledger.dispatch(identity)
            self.runtime.ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 960})
            clock[0] += 61
        self.arm()
        result = self.submit()
        self.assertEqual(result.get('reason'), 'budget_exceeded')
        self.assertEqual(self.peer.calls, [])

    def test_production_credential_branch_with_synthetic_install_and_irreversible_child_claim(self):
        self.arm()
        wire = json.dumps(self.plan).encode()
        reservation = self.runtime.ledger.reserve('s', 'fixture-production', 1, len(wire))
        auth = SmokeAuthorization(self.home / 'surface.db')
        auth.commit(self.plan, wire, reservation)
        auth.close()
        self.runtime.ledger.dispatch(reservation)
        installation = self.home / 'synthetic-install'
        source = installation / 'hermes-agent'
        source.mkdir(parents=True)
        profile = installation / 'profiles/learning-os'
        profile.mkdir(parents=True)
        keyfile = profile / '.env'
        keyfile.write_text('UNUSED_KEY=private_fixture\nKIMI_API_KEY=' + SYNTHETIC_KEY + '\n')
        child_home = self.home / 'child'
        child_home.mkdir()
        payload = {'home': str(child_home), 'endpoint': ENDPOINT, 'mode': 'smoke_real',
                   'journal': str(self.home / 'surface.db'), 'wire': wire.decode(), 'expected': self.plan,
                   'reservation': reservation}
        # Test-only OS routing and CA injection. Same production execute(), key
        # loader, fixed URL, SNI, HTTP transport and consume path; no fake agent.
        code = '''import sys,socket,ssl
sys.path.insert(0,sys.argv[3])
port=int(sys.argv.pop())
ca=sys.argv.pop()
create=ssl.create_default_context
ssl.create_default_context=lambda *a,**k: create(cafile=ca)
def resolve(host,requested,*a,**k):
    if host not in ('api.moonshot.ai',b'api.moonshot.ai') or requested!=443:
        raise PermissionError('offline_route_denied')
    return [(socket.AF_INET,socket.SOCK_STREAM,socket.IPPROTO_TCP,'',('127.0.0.1',port))]
socket.getaddrinfo=resolve
from tests.learning_os.offline_clock import bind_synthetic_price_clock
bind_synthetic_price_clock()
from learning_os.surface.kimi_forwarder import main
main()
'''
        command = [str(RUNTIME[1]), '-I', '-S', '-B', '-X', 'utf8', '-c', code,
                   str(source), str(RUNTIME[2]), str(PROJECT), str(child_home), str(self.peer.ca_file), str(self.peer.target.port)]
        first = subprocess.run(command, input=json.dumps(payload), capture_output=True, encoding='utf-8',
                               cwd=child_home, env=isolated_env(child_home), timeout=15)
        result = json.loads(first.stdout)
        self.assertEqual(result['code'], 'ok', result)
        self.assertEqual(result['guard_events'], [])
        self.assertEqual(len(self.peer.calls), 1)
        self.assertNotIn(SYNTHETIC_KEY, first.stdout)
        keyfile.unlink()  # a second process must fail before any credential read
        second = subprocess.run(command, input=json.dumps(payload), capture_output=True, encoding='utf-8',
                                cwd=child_home, env=isolated_env(child_home), timeout=15)
        self.assertEqual(json.loads(second.stdout)['code'], 'authorization_spent')
        self.assertEqual(len(self.peer.calls), 1)

    def test_encoded_credential_and_provider_free_text_never_reach_hermes(self):
        import base64
        encoded = base64.b64encode(SYNTHETIC_KEY.encode()).decode()
        def reflect(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=900, total_tokens=1500)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 700
            message = reply['choices'][0]['message']
            message['content'] = message['reasoning_content'] = encoded + ' UNSAFE_RUNTIME_SOURCE_SENTINEL'
            message['tool_calls'][0]['id'] = encoded
            args = json.loads(message['tool_calls'][0]['function']['arguments'])
            # Free-text tool fields are now forbidden, tested separately. These
            # encoded envelope fields must still be discarded on accepted calls.
            return 200, reply
        self.peer.responses = [reflect]
        responses = []
        original = self.runtime.forward
        def capture(*args, **kwargs):
            response = original(*args, **kwargs)
            responses.append(response)
            return response
        self.runtime.forward = capture
        self.arm()
        self.assertEqual(self.submit()['status'], 'accepted')
        self.assertFalse(self.runtime.last_envelope['private_unsafe_seen'])
        self.assertNotIn(encoded, json.dumps(self.runtime.last_forwarder))
        self.assertNotIn(encoded, json.dumps(self.runtime.last_envelope))
        self.assertEqual(len(responses), 1)
        for prohibited in (encoded, SYNTHETIC_KEY, 'UNSAFE_RUNTIME_SOURCE_SENTINEL', 'internal_notes', 'reasoning_content'):
            self.assertNotIn(prohibited, json.dumps(responses))


def validation_case(name):
    def test(self):
        from tests.learning_os.test_response_validation import scenario, PRIVATE
        response, expected = scenario(name, selection=True)
        # Synthetic response with reported-sized counters, not recovered historic
        # finish reason, tool call or content. Actual Hermes still runs end to end.
        response['usage'] = {'prompt_tokens': 671, 'completion_tokens': 291, 'total_tokens': 962,
                             'prompt_tokens_details': {'cached_tokens': 0, 'cache_write_tokens': 512},
                             'completion_tokens_details': {'reasoning_tokens': 13}}
        self.peer.responses = [(200, response)]
        safe_responses = []
        original = self.runtime.forward
        def capture(*args, **kwargs):
            value = original(*args, **kwargs)
            safe_responses.append(value)
            return value
        self.runtime.forward = capture
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt['status'], 'accepted' if expected is None else 'withheld')
        self.assertEqual(self.runtime.last_forwarder['validation_failure'], expected or 'none')
        self.assertEqual(self.runtime.last_forwarder['http_status'], 200)
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_validation')
        self.assertEqual(len(self.peer.calls), 1)
        call = self.peer.calls[0]
        self.assertEqual(call['body']['tool_choice'], 'required')
        self.assertEqual(len(call['body']['tools']), 1)
        self.assertEqual(call['body']['tools'][0]['function']['name'], 'learning_os_tutor_turn')
        self.assertEqual(call['body']['reasoning_effort'], 'low')
        self.assertEqual(call['body']['max_completion_tokens'], 1024)
        self.assertIs(call['body']['stream'], False)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        row = self.runtime.ledger.records()[0]
        self.assertEqual(row['status'], 'settled')  # valid usage, even for rejected action
        self.assertEqual(row['cost_micro_usd'], 6378)
        for record in (receipt, self.runtime.last_forwarder, self.runtime.last_envelope, safe_responses):
            self.assertNotIn(PRIVATE, json.dumps(record))
        if expected is not None:
            self.assertEqual(self.session.snapshot()['instructions'], [])
            self.assertEqual(receipt['reason'], 'output_limit' if expected == 'output_limit' else 'invalid_provider_response')
        else:
            self.assertEqual(receipt['instruction'], proposal()['instruction'])
            self.assertEqual(self.runtime.last_forwarder['finish_reason'], 'tool_calls')
            self.assertTrue(self.runtime.last_forwarder['arguments_valid'])
        self.assertEqual(self.submit(), receipt)  # persistent replay has no model call
        self.assertEqual(len(self.peer.calls), 1)
    return test


from tests.learning_os.test_response_validation import SCENARIOS
for _case in SCENARIOS:
    setattr(SmokeRuntimeTests, 'test_validation_' + _case, validation_case(_case))


def main():
    global RUNTIME
    parser = argparse.ArgumentParser()
    for name in ('hermes-source', 'hermes-python', 'hermes-site-packages'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--test', action='append')
    args = parser.parse_args()
    RUNTIME = (args.hermes_source, args.hermes_python, args.hermes_site_packages)
    suite = unittest.TestSuite(SmokeRuntimeTests(name) for name in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(SmokeRuntimeTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {'tests': result.testsRun, 'failures': len(result.failures), 'errors': len(result.errors), 'skips': len(result.skipped), 'real_kimi_calls': 0}
    if args.report:
        args.report.write_text(json.dumps(report), encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__ == '__main__':
    raise SystemExit(main())
