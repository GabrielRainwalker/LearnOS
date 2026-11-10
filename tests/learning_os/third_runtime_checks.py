"""Installed Hermes + final ordinal-3 forwarder, synthetic HTTPS only."""
import argparse
import hashlib
import json
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.third_transport import ThirdSmokeRuntime, _OfflineThirdPermit
from learning_os.surface.third_authorization import CONFIRMATION
from learning_os.surface.third_launcher import outcome_kind, harness_rejection
from learning_os.surface.session import SurfaceSession
from learning_os.surface.session import isolated_env
from learning_os.surface.live_transport import SYNTHETIC_KEY
from learning_os.surface.projection import PROJECT
from learning_os.surface.projection import build_request
from learning_os.surface.usage import ForwardingError
from tests.learning_os.test_second_smoke import synthetic_legacy, FP
from tests.learning_os.test_third_smoke import synthetic_second, NOW
from tests.learning_os.test_harness import FIXTURE
from tests.learning_os.live_mock import KimiMock
from tests.learning_os.smoke_runtime_checks import FAULT_CAPS, validation_case
from tests.learning_os.test_response_validation import SCENARIOS
from tests.learning_os.second_runtime_checks import SecondRuntimeTests

RUNTIME = None


class ThirdRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-third-offline-')
        self.home = Path(self.temp.name)
        state = self.home / '.learning-os-gate-b'
        state.mkdir()
        self.old, self.second, self.new = [state / p for p in ('surface.sqlite3', 'second.sqlite3', 'third.sqlite3')]
        self.sha = synthetic_legacy(self.old)
        self.second_sha = synthetic_second(self.second, self.old, self.sha)
        self.peer = KimiMock(self.home, smoke=True).__enter__()
        self.runtime = self.make_runtime()
        self.session = SurfaceSession(self.home / 'core.db', self.new, self.runtime)
        self.identity = self.session.snapshot()['request_id']
        self.session.harness.submit(self.session.session_id, self.identity, json.dumps(FIXTURE['initial']))
        self.plan = self.runtime.project_request(build_request(self.session.harness, self.session.session_id,
            learner_production=FIXTURE['initial']['production']))

    def make_runtime(self):
        return ThirdSmokeRuntime(*RUNTIME, self.new, self.old, _OfflineThirdPermit(dict(FP)),
            mock=self.peer.target, clock=lambda: NOW, timeout_caps=FAULT_CAPS,
            first_sha=self.sha, second_sha=self.second_sha)

    def tearDown(self):
        self.session.close()
        self.runtime.close()
        self.peer.__exit__(None, None, None)
        self.assertEqual(hashlib.sha256(self.old.read_bytes()).hexdigest(), self.sha)
        self.assertEqual(hashlib.sha256(self.second.read_bytes()).hexdigest(), self.second_sha)
        self.temp.cleanup()

    def arm(self):
        self.runtime.arm(self.plan, CONFIRMATION, self.session.session_id, self.identity)

    submit = SecondRuntimeTests.submit

    def assert_spent(self, status='unresolved'):
        self.assertEqual(self.runtime.ledger.records()[0]['status'], status)
        db = sqlite3.connect(self.new)
        try:
            self.assertEqual(db.execute('SELECT status,ordinal FROM third_authority').fetchone(), ('consumed', 3))
        finally:
            db.close()
        count = len(self.peer.calls)
        self.runtime.close()
        self.runtime = self.make_runtime()
        self.session.runtime = self.runtime
        with self.assertRaises(ForwardingError): self.arm()
        self.assertEqual(len(self.peer.calls), count)

    def test_structural_failure_distinct_from_pedagogical_and_harness_failure(self):
        self.peer.responses = ['incomplete_tool']
        self.arm()
        receipt = self.submit()
        self.assertEqual(outcome_kind(receipt, self.runtime.last_forwarder), 'provider_response_contract_rejection')
        self.assertEqual(self.runtime.last_forwarder['validation_failure'], 'arguments_json')

    def test_http_failure_not_misreported_as_pedagogical(self):
        self.peer.responses = [(403, {'error': {'message': 'PRIVATE'}})]
        self.arm()
        self.assertEqual(outcome_kind(self.submit(), self.runtime.last_forwarder), 'provider_http_failure')
        self.assert_spent()

    def test_harness_rejects_schema_valid_wrong_phase_after_provider_200(self):
        def wrong_phase(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=900, total_tokens=1500)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 700
            function = reply['choices'][0]['message']['tool_calls'][0]['function']
            args = json.loads(function['arguments'])
            # A state change after the request plan was bound must still be
            # caught by the actual harness, beyond selection/schema admission.
            with self.session.harness._store.transaction() as db:
                db.execute("UPDATE exercises SET phase='Intervene' WHERE session_id=?", (self.session.session_id,))
            return 200, reply
        self.peer.responses = [wrong_phase]
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt['status'], 'withheld')
        self.assertEqual(outcome_kind(receipt, self.runtime.last_forwarder,
            harness_rejection=harness_rejection(self.session, self.identity)), 'harness_policy_rejection')
        self.assertEqual(self.runtime.last_forwarder['validation_failure'], 'none')
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertEqual(len(self.peer.calls), 1)

    def test_literal_instruction_and_encoded_notes_rejected_before_harness(self):
        from learning_os.surface.live_transport import SYNTHETIC_KEY
        import base64
        encoded = base64.b64encode(SYNTHETIC_KEY.encode()).decode()
        def unsafe(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=291, total_tokens=891)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 13
            function = reply['choices'][0]['message']['tool_calls'][0]['function']
            args = json.loads(function['arguments'])
            args.update(instruction='Use theta = 21.68', internal_notes=encoded)
            function['arguments'] = json.dumps(args)
            return 200, reply
        self.peer.responses = [unsafe]
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['validation_failure'], 'arguments_schema')
        self.assertIsNone(harness_rejection(self.session, self.identity))
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertNotIn(encoded, json.dumps(self.runtime.last_envelope))
        self.assertNotIn(encoded, json.dumps(self.runtime.last_forwarder))
        self.assert_spent('settled')

    def test_unauthorized_selection_cannot_reveal_or_replay(self):
        def unauthorized(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=291, total_tokens=891)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 13
            reply['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = json.dumps(
                {'instruction_id': 'hint:reveal', 'diagnosis': 'sem_execucao'})
            return 200, reply
        self.peer.responses = [unauthorized]
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['validation_failure'], 'selection_not_authorized')
        self.assertIsNone(harness_rejection(self.session, self.identity))
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertEqual(self.submit(), receipt)
        self.assertEqual(len(self.peer.calls), 1)
        self.assert_spent('settled')

    def test_budget_exhaustion_prevents_forwarder_and_credentials(self):
        self.runtime.close()
        self.second.unlink()
        self.second_sha = synthetic_second(self.second, self.old, self.sha,
            [{'session_id': 'learning-os-ponder', 'cost_micro_usd': 200000}])
        self.runtime = self.make_runtime()
        self.session.runtime = self.runtime
        self.arm()
        original = subprocess.run
        def no_forwarder(*args, **kwargs):
            if any(str(arg).endswith('kimi_forwarder.py') for arg in args[0]):
                self.fail('overspending must stop before credential-owning child')
            return original(*args, **kwargs)
        with patch('learning_os.surface.smoke_transport.subprocess.run', side_effect=no_forwarder):
            self.assertEqual(self.submit().get('reason'), 'budget_exceeded')
        self.assertEqual(self.peer.calls, [])
        self.assertEqual(self.runtime.ledger.records(), [])

    def test_forged_fourth_ordinal_cannot_load_credentials_or_dispatch(self):
        self.arm()
        options = self.runtime.forwarding_options
        self.runtime.forwarding_options = lambda: {**options(), 'authorization_ordinal': 4}
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'authority_consume')
        self.assertEqual(self.peer.calls, [])

    def test_tls_failure_has_no_http_request_and_no_second_attempt(self):
        with tempfile.TemporaryDirectory() as folder:
            other = KimiMock(folder, smoke=True)
            try:
                self.peer.target.ca_file = other.ca_file
                self.runtime.target = self.peer.target
                self.arm()
                receipt = self.submit()
                self.assertEqual(receipt['status'], 'withheld')
                self.assertEqual(outcome_kind(receipt, self.runtime.last_forwarder), 'provider_transport_failure')
                self.assertEqual(self.peer.calls, [])
                self.assert_spent()
            finally:
                other.server.server_close()

    def test_production_credential_branch_competing_children_and_replay(self):
        self.arm()
        wire = json.dumps(self.plan).encode()
        reservation = self.runtime.ledger.reserve(self.session.session_id, self.identity, 1, len(wire))
        auth = self.runtime.authorization()
        auth.commit(self.plan, wire, reservation)
        auth.close()
        self.runtime.ledger.dispatch(reservation)
        install = self.home / 'synthetic-install'
        source = install / 'hermes-agent'
        source.mkdir(parents=True)
        profile = install / 'profiles/learning-os'
        profile.mkdir(parents=True)
        keyfile = profile / '.env'
        keyfile.write_text('KIMI_API_KEY='+SYNTHETIC_KEY+'\n')
        child_home = self.home / 'child'
        child_home.mkdir()
        payload = {'home': str(child_home), 'endpoint': 'https://api.moonshot.ai/v1/chat/completions',
                   'mode': 'smoke_real', 'journal': str(self.new), 'wire': wire.decode(),
                   'expected': self.plan, 'reservation': reservation, **self.runtime.forwarding_options()}
        # Only this test interpreter substitutes an entirely synthetic project,
        # history hashes, DNS and trust root. Same production HTTP/key/claim code.
        code = '''import sys,socket,ssl
sys.path.insert(0,sys.argv[3])
root=sys.argv.pop(); second=sys.argv.pop(); first=sys.argv.pop()
port=int(sys.argv.pop()); ca=sys.argv.pop()
create=ssl.create_default_context
ssl.create_default_context=lambda *a,**k: create(cafile=ca)
def resolve(host,requested,*a,**k):
    if host not in ('api.moonshot.ai',b'api.moonshot.ai') or requested!=443:
        raise PermissionError('offline_route_denied')
    return [(socket.AF_INET,socket.SOCK_STREAM,socket.IPPROTO_TCP,'',('127.0.0.1',port))]
socket.getaddrinfo=resolve
from pathlib import Path
import learning_os.surface.projection as projection
import learning_os.surface.second_authorization as second_auth
projection.PROJECT=Path(root)
second_auth.HISTORICAL_SHA=first
import learning_os.surface.third_authorization as third
third.SECOND_SHA=second
original=third.history_digest
third.history_digest=lambda a=first,b=second: original(a,b)
from tests.learning_os.offline_clock import bind_synthetic_price_clock
bind_synthetic_price_clock()
from learning_os.surface.kimi_forwarder import main
main()
'''
        command = [str(RUNTIME[1]), '-I', '-S', '-B', '-X', 'utf8', '-c', code, str(source),
                   str(RUNTIME[2]), str(PROJECT), str(child_home), str(self.peer.ca_file),
                   str(self.peer.target.port), self.sha, self.second_sha, str(self.home)]
        def child():
            return subprocess.run(command, input=json.dumps(payload), capture_output=True, encoding='utf-8',
                                  cwd=child_home, env=isolated_env(child_home), timeout=20)
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=2) as pool:
            children = list(pool.map(lambda _: child(), range(2)))
        self.assertEqual(sorted(json.loads(c.stdout)['code'] for c in children), ['authorization_spent', 'ok'],
                         [c.stdout for c in children])
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.peer.max_active, 1)
        for c in children:
            self.assertEqual(c.returncode, 0)
            self.assertEqual(c.stderr, '')
            self.assertEqual(json.loads(c.stdout)['guard_events'], [])
            self.assertNotIn(SYNTHETIC_KEY, c.stdout)
        keyfile.unlink()
        self.assertEqual(json.loads(child().stdout)['code'], 'authorization_spent')
        self.assertEqual(len(self.peer.calls), 1)


# Reuse already reviewed actual-agent checks, not a second agent implementation.
for _name in (
    'test_actual_loop_low_exact_gate_auth_and_private_output', 'test_actual_dirty_history_has_no_gold_or_source',
    'test_missing_runtime_admission_cannot_reach_forwarder', 'test_auxiliary_calls_cannot_use_second_authority',
    'test_header_timeout_keeps_both_holds_and_no_retry', 'test_body_timeout_preserves_http_and_unknown_cost',
    'test_partial_response_keeps_holds', 'test_process_termination_keeps_hold_and_consumed_identity',
    'test_fingerprint_change_before_dispatch_denies', 'test_changed_certification_callback_denies_before_arm',
    'test_429_has_no_retry_and_consumes_second_authority', 'test_encoded_private_prose_and_reasoning_never_reach_hermes',
    'test_child_fingerprint_mismatch_fails_before_credentials', 'test_credential_failure_consumes_grant_and_retains_hold'):
    setattr(ThirdRuntimeTests, _name, getattr(SecondRuntimeTests, _name))

for _case in SCENARIOS:
    setattr(ThirdRuntimeTests, 'test_validation_' + _case, validation_case(_case))


def envelope_case(name, failure):
    def test(self):
        from tests.learning_os.test_response_validation import reply
        value = reply()
        value['usage'] = {'prompt_tokens': 671, 'completion_tokens': 291, 'total_tokens': 962,
                         'completion_tokens_details': {'reasoning_tokens': 13}}
        if name == 'json': value = '{'
        elif name == 'envelope': value = []
        elif name == 'credential': value['choices'][0]['message']['reasoning_content'] = SYNTHETIC_KEY
        elif name == 'usage': value.pop('usage')
        elif name == 'choices_missing': value.pop('choices')
        elif name == 'choices_multiple': value['choices'] *= 2
        self.peer.responses = [(200, value)]
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['validation_failure'], failure)
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertEqual(len(self.peer.calls), 1)
        self.assertNotIn(SYNTHETIC_KEY, json.dumps(self.runtime.last_forwarder))
    return test


for _name, _failure in (('json', 'response_json'), ('envelope', 'response_envelope'),
                       ('credential', 'credential_reflection'), ('usage', 'usage_contract'),
                       ('choices_missing', 'choices'), ('choices_multiple', 'choices')):
    setattr(ThirdRuntimeTests, 'test_envelope_' + _name, envelope_case(_name, _failure))


def main():
    global RUNTIME
    parser = argparse.ArgumentParser()
    for name in ('hermes-source', 'hermes-python', 'hermes-site-packages'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--test', action='append')
    args = parser.parse_args()
    RUNTIME = (args.hermes_source, args.hermes_python, args.hermes_site_packages)
    import tests.learning_os.second_runtime_checks as previous
    previous.RUNTIME = RUNTIME
    suite = (unittest.TestSuite(ThirdRuntimeTests(name) for name in args.test) if args.test
             else unittest.defaultTestLoader.loadTestsFromTestCase(ThirdRuntimeTests))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {'tests': result.testsRun, 'failures': len(result.failures), 'errors': len(result.errors),
              'skips': len(result.skipped), 'real_kimi_calls': 0, 'real_profile_access': False}
    if args.report: args.report.write_text(json.dumps(report), encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__ == '__main__':
    raise SystemExit(main())
