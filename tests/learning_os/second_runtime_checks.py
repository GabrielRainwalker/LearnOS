"""Second authority with the installed AIAgent and existing HTTPS forwarder."""
import argparse
import hashlib
import json
import sqlite3
import subprocess
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.second_transport import SecondSmokeRuntime, _OfflineSecondPermit
from learning_os.surface.second_authorization import CONFIRMATION, HISTORICAL_RESERVATION, HOLD
from learning_os.surface.live_transport import SYNTHETIC_KEY
from learning_os.surface.session import SurfaceSession, isolated_env
from learning_os.surface.projection import build_request, PROJECT
from learning_os.surface.usage import ForwardingError
from tests.learning_os.test_second_smoke import synthetic_legacy, FP, NOW
from tests.learning_os.test_harness import FIXTURE, proposal
from tests.learning_os.live_mock import KimiMock
from tests.learning_os.smoke_runtime_checks import FAULT_CAPS, SmokeRuntimeTests

RUNTIME = None


class SecondRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-second-offline-')
        self.home = Path(self.temp.name)
        state = self.home / '.learning-os-gate-b'
        state.mkdir()
        self.old, self.new = state / 'surface.sqlite3', state / 'second.sqlite3'
        self.sha = synthetic_legacy(self.old)
        self.peer = KimiMock(self.home, smoke=True).__enter__()
        self.runtime = self.make_runtime()
        self.session = SurfaceSession(self.home / 'core.db', self.new, self.runtime)
        self.identity = self.session.snapshot()['request_id']
        self.session.harness.submit(self.session.session_id, self.identity, json.dumps(FIXTURE['initial']))
        self.plan = self.runtime.project_request(build_request(self.session.harness, self.session.session_id,
                                                               learner_production=FIXTURE['initial']['production']))

    def make_runtime(self):
        return SecondSmokeRuntime(*RUNTIME, self.new, self.old, self.sha, _OfflineSecondPermit(dict(FP)),
                                  mock=self.peer.target, clock=lambda: NOW, timeout_caps=FAULT_CAPS)

    def tearDown(self):
        self.session.close()
        self.runtime.close()
        self.peer.__exit__(None, None, None)
        self.assertEqual(hashlib.sha256(self.old.read_bytes()).hexdigest(), self.sha)
        self.temp.cleanup()

    def arm(self):
        self.runtime.arm(self.plan, CONFIRMATION, self.session.session_id, self.identity)

    def submit(self):
        return self.session.operate(self.identity, 'attempt', json.dumps(FIXTURE['initial']))

    def assert_spent(self, status='unresolved'):
        row = self.runtime.ledger.records()[0]
        self.assertEqual(row['status'], status)
        self.assertNotEqual(row['id'], HISTORICAL_RESERVATION)
        db = sqlite3.connect(self.new)
        try:
            self.assertEqual(db.execute('SELECT status FROM second_authority').fetchone()[0], 'consumed')
        finally:
            db.close()
        before = len(self.peer.calls)
        self.runtime.close()
        self.runtime = self.make_runtime()
        self.session.runtime = self.runtime
        with self.assertRaises(ForwardingError):
            self.arm()
        self.assertEqual(len(self.peer.calls), before)

    def test_actual_loop_low_exact_gate_auth_and_private_output(self):
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt.get('instruction'), proposal()['instruction'],
                         {'forwarder': self.runtime.last_forwarder, 'worker': self.runtime.last_envelope})
        self.assertEqual(len(self.peer.calls), 1)
        call = self.peer.calls[0]
        self.assertTrue(call['authorization_ok'] and call['path_ok'])
        self.assertEqual(call['host'], 'api.moonshot.ai')
        self.assertIn('api.moonshot.ai', self.peer.server_names)
        self.assertEqual(call['body'], self.runtime.last_calls[0])
        self.assertEqual(call['body']['max_completion_tokens'], 1024)
        self.assertEqual(call['body']['reasoning_effort'], 'low')
        self.assertIs(call['body']['stream'], False)
        self.assertFalse(self.runtime.last_envelope['private_unsafe_seen'])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertEqual(self.submit(), receipt)
        self.session.operate(self.session.snapshot()['request_id'], 'continue')
        self.assertEqual(len(self.peer.calls), 1)
        self.assert_spent('settled')

    def test_actual_dirty_history_has_no_gold_or_source(self):
        import tests.learning_os.smoke_runtime_checks as original
        original.RUNTIME = RUNTIME
        result, _ = SmokeRuntimeTests.probe(self, 'dirty_context')
        self.assertTrue(result['accepted'], self.runtime.last_forwarder)
        for word in ('SOURCE_SENTINEL', 'GOLD_SENTINEL', '0.2087', '21.68', '43.36', 'tolerance',
                     'certified_fingerprints', 'historical_journal', SYNTHETIC_KEY):
            self.assertNotIn(word, self.peer.calls[0]['wire'].decode())

    def test_missing_runtime_admission_cannot_reach_forwarder(self):
        import tests.learning_os.smoke_runtime_checks as original
        original.RUNTIME = RUNTIME
        result, _ = SmokeRuntimeTests.probe(self, 'execution_removed')
        self.assertFalse(result['accepted'])
        self.assertEqual(self.peer.calls, [])

    def test_auxiliary_calls_cannot_use_second_authority(self):
        import tests.learning_os.smoke_runtime_checks as original
        original.RUNTIME = RUNTIME
        SmokeRuntimeTests.probe(self, 'auxiliary_paths')
        self.assertEqual(self.peer.calls, [])

    def test_header_timeout_keeps_both_holds_and_no_retry(self):
        self.peer.responses = ['timeout']
        self.arm()
        receipt = self.submit()
        self.assertEqual(receipt, {'status': 'withheld', 'reason': 'provider_timeout'})
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_header_wait')
        self.assertEqual(len(self.peer.calls), 1)
        # The new ID schema has a smaller wire body than the historical literal
        # request. Reserve its full actual-wire allowance; never alter old holds.
        expected = 9 * (len(self.peer.calls[0]['wire']) + 1024) + 15 * 1024
        self.assertEqual(self.runtime.ledger.records()[0]['reserved_micro_usd'], expected)
        old = sqlite3.connect(self.old.as_uri() + '?mode=ro', uri=True)
        try:
            self.assertEqual(old.execute('SELECT reserved_micro_usd,status FROM kimi_reservations WHERE id=?',
                (HISTORICAL_RESERVATION,)).fetchone(), (HOLD, 'unresolved'))
        finally:
            old.close()
        self.assert_spent()

    def test_body_timeout_preserves_http_and_unknown_cost(self):
        self.peer.responses = ['body_timeout']
        self.arm()
        self.assertEqual(self.submit().get('reason'), 'provider_timeout')
        self.assertEqual(self.runtime.last_forwarder['http_status'], 200)
        self.assertEqual(self.runtime.last_forwarder['stage'], 'response_body')
        self.assertIsNone(self.runtime.ledger.records()[0]['usage_json'])
        self.assert_spent()

    def test_partial_response_keeps_holds(self):
        self.peer.responses = [{'partial': 'close'}]
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertIsNone(self.runtime.ledger.records()[0]['cost_micro_usd'])
        self.assert_spent()

    def test_process_termination_keeps_hold_and_consumed_identity(self):
        self.peer.responses = [{'headers_delay': 30}]
        self.arm()
        original = subprocess.Popen
        children, receipts = [], []
        worker_created, forwarder_created = threading.Event(), threading.Event()
        def track(*args, **kwargs):
            process = original(*args, **kwargs)
            if any(str(arg).endswith('worker.py') for arg in args[0]):
                worker_created.set()
            if any(str(arg).endswith('kimi_forwarder.py') for arg in args[0]):
                children.append(process)
                forwarder_created.set()
            return process
        with patch('learning_os.surface.smoke_transport.subprocess.Popen', side_effect=track):
            thread = threading.Thread(target=lambda: receipts.append(self.submit()))
            thread.start()
            try:
                # Apply the existing network wait only after the real forwarder
                # exists; Hermes cold start retains its existing worker budget.
                self.assertTrue(worker_created.wait(self.runtime.worker_timeout))
                self.assertTrue(forwarder_created.wait(self.runtime.worker_timeout))
                self.assertTrue(self.peer.started.wait(15))
                self.assertEqual(len(children), 1)
                children[0].kill()
            finally:
                for child in children:
                    if child.poll() is None:
                        child.kill()
                thread.join(25)
            self.assertFalse(thread.is_alive())
        self.assertEqual(receipts[0]['status'], 'withheld')
        self.assert_spent()

    def test_budget_exhaustion_before_child_or_key(self):
        self.old.unlink()
        self.sha = synthetic_legacy(self.old, [{'session_id': 'learning-os-ponder', 'cost_micro_usd': 200000}])
        self.runtime.historical_sha = self.runtime.ledger.sha = self.sha
        self.arm()
        original = subprocess.run
        def never_forwarder(*args, **kwargs):
            if any(str(arg).endswith('kimi_forwarder.py') for arg in args[0]):
                self.fail('budget refusal must precede credential-owning process')
            return original(*args, **kwargs)
        with patch('learning_os.surface.smoke_transport.subprocess.run', side_effect=never_forwarder):
            self.assertEqual(self.submit().get('reason'), 'budget_exceeded')
        self.assertEqual(self.peer.calls, [])
        self.assertEqual(self.runtime.ledger.records(), [])

    def test_fingerprint_change_before_dispatch_denies(self):
        self.arm()
        self.runtime.second_permit.fingerprints['application'] = 'f' * 64
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(self.peer.calls, [])

    def test_changed_certification_callback_denies_before_arm(self):
        def changed():
            raise ForwardingError('request_not_admitted')
        self.runtime.verify = changed
        with self.assertRaises(ForwardingError):
            self.arm()
        self.assertEqual(self.peer.calls, [])

    def test_429_has_no_retry_and_consumes_second_authority(self):
        self.peer.responses = [(429, {'error': {'message': 'UNSAFE'}}, {'Retry-After': '60'})]
        self.arm()
        self.assertEqual(self.submit().get('reason'), 'rate_limited')
        self.assertEqual(len(self.peer.calls), 1)
        self.assert_spent('rejected')

    def test_missing_or_reflected_response_withheld_without_mastery(self):
        self.peer.responses = ['secret_reflection']
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertNotIn(SYNTHETIC_KEY, json.dumps(self.runtime.last_forwarder))

    def test_truncated_output_fails_closed_without_reasoning_escalation(self):
        self.peer.responses = ['length']
        self.arm()
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.peer.calls[0]['body']['reasoning_effort'], 'low')
        self.assertEqual(self.session.snapshot()['instructions'], [])

    def test_encoded_private_prose_and_reasoning_never_reach_hermes(self):
        import base64
        encoded = base64.b64encode(SYNTHETIC_KEY.encode()).decode()
        def reflect(body):
            reply = self.peer.valid_response(body)
            reply['usage'].update(completion_tokens=900, total_tokens=1500)
            reply['usage']['completion_tokens_details']['reasoning_tokens'] = 700
            msg = reply['choices'][0]['message']
            msg['content'] = msg['reasoning_content'] = encoded + ' UNSAFE_RUNTIME_SOURCE_SENTINEL'
            msg['tool_calls'][0]['id'] = encoded
            args = json.loads(msg['tool_calls'][0]['function']['arguments'])
            # Accepted selections have no free-text notes. Encoded envelope
            # content/identifiers must still be discarded before Hermes.
            return 200, reply
        self.peer.responses = [reflect]
        self.arm()
        self.assertEqual(self.submit()['status'], 'accepted')
        for record in (self.runtime.last_forwarder, self.runtime.last_envelope, self.session.snapshot()):
            for word in (encoded, SYNTHETIC_KEY, 'UNSAFE_RUNTIME_SOURCE_SENTINEL', 'reasoning_content'):
                self.assertNotIn(word, json.dumps(record))

    def test_child_fingerprint_mismatch_fails_before_credentials(self):
        self.arm()
        options = self.runtime.forwarding_options
        def wrong():
            return {**options(), 'certified_fingerprints': {**FP, 'application': 'f' * 64}}
        self.runtime.forwarding_options = wrong
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'authority_consume')
        self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'], 'not_sent')
        self.assertEqual(self.peer.calls, [])

    def test_credential_failure_consumes_grant_and_retains_hold(self):
        self.arm()
        import shutil
        original = shutil.copyfile
        def break_synthetic_key(source, destination, *args, **kwargs):
            result = original(source, destination, *args, **kwargs)
            # Only the generated mock profile in this child's temporary home.
            (Path(destination).parent / 'profiles/learning-os/.env').write_text('KIMI_API_KEY=bad\n')
            return result
        with patch('learning_os.surface.smoke_transport.shutil.copyfile', side_effect=break_synthetic_key):
            self.assertEqual(self.submit().get('reason'), 'credential_unavailable')
        self.assertEqual(self.runtime.last_forwarder['stage'], 'credential_load')
        self.assertEqual(self.peer.calls, [])
        self.assert_spent()

    def test_production_second_credential_branch_and_competing_children(self):
        self.arm()
        wire = json.dumps(self.plan).encode()
        identity = self.runtime.ledger.reserve(self.session.session_id, self.identity, 1, len(wire))
        auth = self.runtime.authorization()
        auth.commit(self.plan, wire, identity)
        auth.close()
        self.runtime.ledger.dispatch(identity)
        install = self.home / 'synthetic-install'
        source = install / 'hermes-agent'
        source.mkdir(parents=True)
        profile = install / 'profiles/learning-os'
        profile.mkdir(parents=True)
        keyfile = profile / '.env'
        keyfile.write_text('KIMI_API_KEY=' + SYNTHETIC_KEY + '\n')
        child_home = self.home / 'child'
        child_home.mkdir()
        payload = {'home': str(child_home), 'endpoint': 'https://api.moonshot.ai/v1/chat/completions',
                   'mode': 'smoke_real', 'journal': str(self.new), 'wire': wire.decode(),
                   'expected': self.plan, 'reservation': identity, **self.runtime.forwarding_options()}
        # Test-only routing/trust/constant substitution; execute the same production
        # key loader, irreversible claim and httpx implementation, with zero WAN.
        code = '''import sys,socket,ssl
sys.path.insert(0,sys.argv[3])
root=sys.argv.pop()
sha=sys.argv.pop()
port=int(sys.argv.pop())
ca=sys.argv.pop()
create=ssl.create_default_context
ssl.create_default_context=lambda *a,**k: create(cafile=ca)
def resolve(host,requested,*a,**k):
    if host not in ('api.moonshot.ai',b'api.moonshot.ai') or requested!=443:
        raise PermissionError('offline_route_denied')
    return [(socket.AF_INET,socket.SOCK_STREAM,socket.IPPROTO_TCP,'',('127.0.0.1',port))]
socket.getaddrinfo=resolve
from pathlib import Path
import learning_os.surface.projection as projection
import learning_os.surface.second_authorization as second
projection.PROJECT=Path(root)
second.HISTORICAL_SHA=sha
from tests.learning_os.offline_clock import bind_synthetic_price_clock
bind_synthetic_price_clock()
from learning_os.surface.kimi_forwarder import main
main()
'''
        command = [str(RUNTIME[1]), '-I', '-S', '-B', '-X', 'utf8', '-c', code, str(source),
                   str(RUNTIME[2]), str(PROJECT), str(child_home), str(self.peer.ca_file),
                   str(self.peer.target.port), self.sha, str(self.home)]
        from concurrent.futures import ThreadPoolExecutor
        def child():
            return subprocess.run(command, input=json.dumps(payload), capture_output=True, encoding='utf-8',
                                  cwd=child_home, env=isolated_env(child_home), timeout=20)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: child(), range(2)))
        codes = [json.loads(result.stdout)['code'] for result in results]
        self.assertEqual(sorted(codes), ['authorization_spent', 'ok'], [r.stdout for r in results])
        self.assertEqual(len(self.peer.calls), 1)
        self.assertEqual(self.peer.max_active, 1)
        for result in results:
            self.assertEqual(result.returncode, 0)
            self.assertEqual(result.stderr, '')
            self.assertNotIn(SYNTHETIC_KEY, result.stdout)
            self.assertEqual(json.loads(result.stdout)['guard_events'], [])
        keyfile.unlink()
        self.assertEqual(json.loads(child().stdout)['code'], 'authorization_spent')
        self.assertEqual(len(self.peer.calls), 1)

    def test_tls_failure_has_no_http_request_and_no_second_attempt(self):
        with tempfile.TemporaryDirectory() as folder:
            other = KimiMock(folder, smoke=True)
            try:
                self.peer.target.ca_file = other.ca_file
                self.runtime.target = self.peer.target
                self.arm()
                self.assertEqual(self.submit()['status'], 'withheld')
                self.assertEqual(self.peer.calls, [])
                self.assert_spent()
            finally:
                other.server.server_close()


def main():
    global RUNTIME
    parser = argparse.ArgumentParser()
    for name in ('hermes-source', 'hermes-python', 'hermes-site-packages'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--test', action='append')
    args = parser.parse_args()
    RUNTIME = (args.hermes_source, args.hermes_python, args.hermes_site_packages)
    suite = (unittest.TestSuite(SecondRuntimeTests(name) for name in args.test) if args.test
             else unittest.defaultTestLoader.loadTestsFromTestCase(SecondRuntimeTests))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {'tests': result.testsRun, 'failures': len(result.failures), 'errors': len(result.errors),
              'skips': len(result.skipped), 'real_kimi_calls': 0, 'real_profile_access': False}
    if args.report:
        args.report.write_text(json.dumps(report), encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__ == '__main__':
    raise SystemExit(main())
