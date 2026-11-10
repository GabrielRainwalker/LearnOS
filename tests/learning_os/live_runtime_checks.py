"""Actual pinned Hermes + SDK + independent gate + HTTPS forwarder + local K3 mock."""
import argparse
import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.live_transport import MockForwardingRuntime, MockTarget
from learning_os.surface.session import SurfaceSession, isolated_env
from learning_os.surface.projection import PROJECT, build_request
from learning_os.surface.usage import ForwardingError, reservation_cost
from tests.learning_os.live_mock import KimiMock
from tests.learning_os.test_harness import FIXTURE, proposal

RUNTIME = None
MEASUREMENTS = []


class ForwardingRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-k3-acceptance-')
        self.home = Path(self.temp.name)
        self.mock = KimiMock(self.home).__enter__()
        self.clock = 1791900000.0
        self.runtime = MockForwardingRuntime(*RUNTIME, self.mock.target, self.home / 'surface.db', clock=lambda: self.clock)
        self.session = SurfaceSession(self.home / 'core.db', self.home / 'surface.db', self.runtime)

    def tearDown(self):
        self.session.close()
        self.runtime.close()
        self.mock.__exit__(None, None, None)
        self.temp.cleanup()

    def submit(self):
        return self.session.operate(self.session.snapshot()['request_id'], 'attempt', json.dumps(FIXTURE['initial']))

    def request(self):
        self.session.harness.submit(self.session.session_id, 'trusted-initial', json.dumps(FIXTURE['initial']))
        return self.runtime.project_request(build_request(self.session.harness, self.session.session_id,
                                                        learner_production=FIXTURE['initial']['production']))

    def direct(self, response):
        self.mock.responses = [response]
        request = self.request()
        return self.runtime.forward(request, json.dumps(request, ensure_ascii=False).encode(), self.session.session_id, 'direct')

    def assert_no_action(self):
        self.assertEqual(self.session.snapshot()['instructions'], [])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})

    def test_actual_ponder_low_exact_wire_private_output_and_mastery(self):
        receipt = self.submit()
        self.assertEqual(receipt.get('instruction'), proposal()['instruction'], self.runtime.last_envelope)
        self.assertEqual(len(self.mock.calls), 1)
        call = self.mock.calls[0]
        self.assertEqual(call['body'], self.runtime.last_calls[0])
        self.assertEqual(call['body']['reasoning_effort'], 'low')
        self.assertEqual(call['body']['max_completion_tokens'], 2048)
        self.assertIs(call['body']['stream'], False)
        self.assertTrue(call['authorization_ok'] and call['path_ok'])
        self.assertFalse(call['admission_forwarded'])
        self.assertTrue(self.runtime.last_envelope['private_unsafe_seen'])
        # Hermes can invoke its private stream callback for non-streaming prose.
        # The serialized requests, not callback names, establish non-streaming.
        self.assertIn('tool_start', self.runtime.last_envelope['private_channels'])
        self.assertLessEqual(len(call['wire']), 4096)
        row = self.runtime.ledger.records()[0]
        self.assertEqual(row['body_bytes'], len(call['wire']))
        self.assertEqual(row['reserved_micro_usd'], reservation_cost(len(call['wire'])))
        self.assertEqual(row['cost_micro_usd'], 22530)
        MEASUREMENTS.append({'phase': 'Diagnose', 'sdk_and_upstream_body_bytes': len(call['wire']),
                             'reserved_micro_usd': row['reserved_micro_usd']})
        self.session.close()
        self.session = SurfaceSession(self.home / 'core.db', self.home / 'surface.db', self.runtime)
        self.assertEqual(self.session.snapshot()['hint_level'], 'H2')
        receipt = self.session.operate(self.session.snapshot()['request_id'], 'continue')
        self.assertEqual(receipt['instruction'], 'Apresente sua nova conta.')
        MEASUREMENTS.append({'phase': 'Intervene', 'sdk_and_upstream_body_bytes': len(self.mock.calls[1]['wire']),
                             'reserved_micro_usd': self.runtime.ledger.records()[1]['reserved_micro_usd']})
        self.assertEqual(self.session.operate(self.session.snapshot()['request_id'], 'attempt', json.dumps(FIXTURE['correction'])), {'status': 'correct'})
        attempts = self.session.harness.attempts(self.session.session_id)
        self.assertFalse(attempts[1]['eligible'])
        self.assertEqual(attempts[1]['parent_id'], attempts[0]['id'])
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'], {})
        self.assertEqual(len(self.mock.calls), 2)

    def test_replay_has_no_provider_call_and_incomplete_stays_same_identity(self):
        raw = json.dumps({'production': 'd = pending', 'values': {'dhkl_nm': .2087}})
        token = self.session.snapshot()['request_id']
        self.assertEqual(self.session.operate(token, 'attempt', raw), {'status': 'incomplete'})
        identity = self.session.harness.state(self.session.session_id)['current_attempt']
        self.assertEqual(self.session.operate(token, 'attempt', raw), {'status': 'incomplete'})
        self.assertEqual(self.mock.calls, [])
        self.assertEqual(self.submit()['status'], 'accepted')
        self.assertEqual(self.session.harness.state(self.session.session_id)['current_attempt'], identity)
        self.assertEqual(len(self.mock.calls), 1)

    def probe(self, case):
        request = self.request()
        with tempfile.TemporaryDirectory(prefix='learning-os-k3-worker-probe-') as home, self.runtime.gate(request, self.session.session_id, 'probe') as gate:
            payload = {'database': str(self.home / 'core.db'), 'session_id': self.session.session_id,
                       'request_id': 'probe', 'request': request, 'gate_url': gate.url,
                       'gate_port': gate.server.server_port, 'admission': gate.token, 'home': home,
                       'mode': 'kimi_mock', 'stream': False, 'probe': case}
            child = subprocess.run([str(RUNTIME[1]), '-I', '-S', '-B', '-X', 'utf8',
                                    str(PROJECT / 'tests/learning_os/surface_probe_worker.py'), str(RUNTIME[0]),
                                    str(RUNTIME[2]), str(PROJECT), home], input=json.dumps(payload), capture_output=True,
                                   encoding='utf-8', env=isolated_env(home), cwd=home, timeout=45)
            self.assertEqual(child.returncode, 0, child.stdout)
            return json.loads(child.stdout), gate.calls, gate.denials

    def test_dirty_history_api_content_system_and_prefill_removed_actual_loop(self):
        result, calls, denied = self.probe('dirty_context')
        self.assertTrue(result['accepted'], result)
        self.assertEqual(denied, 0)
        wire = self.mock.calls[0]['wire'].decode()
        for prohibited in ('SOURCE_SENTINEL', 'GOLD_SENTINEL', '0.2087', '43.36', '21.68', 'eligible', 'tolerance'):
            self.assertNotIn(prohibited, wire)
        self.assertEqual(self.mock.calls[0]['body']['reasoning_effort'], 'low')

    def test_default_native_effort_is_overridden_by_explicit_low(self):
        result, _, _ = self.probe('k3_default_effort')
        self.assertTrue(result['accepted'], result)
        self.assertEqual(self.mock.calls[0]['body']['reasoning_effort'], 'low')

    def test_native_high_effort_is_overridden_by_explicit_low(self):
        result, _, _ = self.probe('k3_high_effort')
        self.assertTrue(result['accepted'], result)
        self.assertEqual(self.mock.calls[0]['body']['reasoning_effort'], 'low')

    def test_streaming_path_denied_before_upstream(self):
        result, _, denied = self.probe('k3_streaming')
        self.assertFalse(result['accepted'])
        self.assertGreater(denied, 0)
        self.assertEqual(self.mock.calls, [])
        self.assert_no_action()

    def test_request_middleware_missing_denied_before_upstream(self):
        result, _, denied = self.probe('request_removed')
        self.assertFalse(result['accepted'])
        self.assertEqual(self.mock.calls, [])
        self.assertGreater(denied, 0)

    def test_execution_admission_missing_denied_before_upstream(self):
        result, _, denied = self.probe('execution_removed')
        self.assertFalse(result['accepted'])
        self.assertEqual(self.mock.calls, [])
        self.assertGreater(denied, 0)

    def test_post_projection_mutation_denied_before_upstream(self):
        result, _, denied = self.probe('post_projection_tamper')
        self.assertFalse(result['accepted'])
        self.assertEqual(self.mock.calls, [])
        self.assertGreater(denied, 0)

    def test_actual_loop_missing_tool_guard_cannot_commit(self):
        result, _, _ = self.probe('guard_removed')
        self.assertFalse(result['accepted'])
        self.assert_no_action()

    def test_actual_loop_missing_execution_binding_cannot_commit(self):
        result, _, _ = self.probe('tool_execution_removed')
        self.assertFalse(result['accepted'])
        self.assert_no_action()

    def test_auxiliary_summary_direct_sdk_and_plugin_paths_do_not_forward(self):
        result, _, _ = self.probe('auxiliary_paths')
        self.assertTrue(all(value != 'unexpected_success' for value in result['outcomes'].values()), result)
        self.assertEqual(self.mock.calls, [])

    def test_worker_network_profile_source_process_and_sqlite_still_denied(self):
        result, _, _ = self.probe('guard_boundary')
        self.assertTrue(all(result['outcomes'].values()), result)
        self.assertEqual(self.mock.calls, [])

    def test_429_actual_loop_never_retries_and_cooldown_persists(self):
        self.mock.responses = [(429, {'error': {'message': 'SECRET_ERROR_SENTINEL'}}, {'Retry-After': '120'})]
        receipt = self.submit()
        self.assertEqual(receipt, {'status': 'withheld', 'reason': 'rate_limited'})
        self.assertEqual(len(self.mock.calls), 1)
        self.assert_no_action()
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'rejected')
        self.runtime.close()
        self.runtime = MockForwardingRuntime(*RUNTIME, self.mock.target, self.home / 'surface.db', clock=lambda: self.clock)
        self.session.runtime = self.runtime
        self.assertEqual(self.session.operate(self.session.snapshot()['request_id'], 'continue')['reason'], 'rate_limited')
        self.assertEqual(len(self.mock.calls), 1)

    def test_2048_length_actual_loop_never_dispatches_incomplete_tool(self):
        self.mock.responses = ['length']
        self.assertEqual(self.submit(), {'status': 'withheld', 'reason': 'output_limit'})
        self.assertEqual(len(self.mock.calls), 1)
        self.assert_no_action()

    def test_incomplete_tool_actual_loop_is_withheld(self):
        self.mock.responses = ['incomplete_tool']
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assert_no_action()
        self.assertEqual(len(self.mock.calls), 1)

    def test_missing_required_fields_actual_loop_is_withheld(self):
        self.mock.responses = ['missing_fields']
        self.assertEqual(self.submit()['status'], 'withheld')
        self.assert_no_action()

    def test_actual_loop_preserves_top_level_cache_and_write_header_usage(self):
        self.mock.responses = ['legacy_cache']
        self.assertEqual(self.submit()['status'], 'accepted')
        record = json.loads(self.runtime.ledger.records()[0]['usage_json'])
        self.assertEqual(record['cached_tokens'], 100)
        self.assertEqual(record['cache_write_tokens'], 200)
        self.assertEqual(record['cost_micro_usd'], 22530)
        self.assertTrue(record['cache_read_known'] and record['cache_write_known'])

    def test_actual_loop_unapproved_cache_ttl_pauses_before_tool_execution(self):
        self.mock.responses = ['one_hour_cache']
        self.assertEqual(self.submit(), {'status': 'withheld', 'reason': 'usage_unknown'})
        self.assert_no_action()
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'unresolved')
        self.assertEqual(self.session.operate(self.session.snapshot()['request_id'], 'continue')['reason'], 'concurrency_limited')
        self.assertEqual(len(self.mock.calls), 1)

    def test_oversized_learner_work_is_persisted_without_truncation_or_dispatch(self):
        raw = json.dumps({**FIXTURE['initial'], 'production': 'd = ' + 'X' * 3990})
        receipt = self.session.operate(self.session.snapshot()['request_id'], 'attempt', raw)
        self.assertEqual(receipt, {'status': 'withheld', 'reason': 'request_too_large'})
        self.assertEqual(self.mock.calls, [])
        self.assertEqual(self.runtime.ledger.records(), [])
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[0]['production'], 'd = ' + 'X' * 3990)
        self.assert_no_action()

    def test_direct_forwarding_error_responses_bounded_no_redirects_or_retries(self):
        for i, response in enumerate(((400, {'error': {'message': 'SECRET_SENTINEL'}}),
                                      (401, {'error': {'message': 'SECRET_SENTINEL'}}),
                                      (403, {'error': {'message': 'SECRET_SENTINEL'}}),
                                      (500, {'error': {'message': 'SECRET_SENTINEL'}}),
                                      (302, {}, {'Location': 'https://api.moonshot.ai/v1/chat/completions'}))):
            with self.subTest(status=response[0]), tempfile.TemporaryDirectory() as folder, KimiMock(folder, responses=[response]) as peer:
                runtime = MockForwardingRuntime(*RUNTIME, peer.target, Path(folder) / 'usage.db')
                try:
                    request = self.runtime.project_request(build_request(self.session.harness, self.session.session_id))
                    with self.assertRaises(ForwardingError):
                        runtime.forward(request, json.dumps(request).encode(), 's', str(i))
                    self.assertEqual(len(peer.calls), 1)
                    self.assertEqual(runtime.ledger.records()[0]['status'], 'unresolved')
                finally:
                    runtime.close()

    def test_direct_malformed_sse_secret_and_oversized_responses_fail_closed(self):
        for response in ('sse', 'bad_json', 'oversized', 'missing_usage', 'multiple_tools', 'secret_reflection', 'output_over', 'input_over'):
            with self.subTest(response=response), tempfile.TemporaryDirectory() as folder, KimiMock(folder, responses=[response]) as peer:
                runtime = MockForwardingRuntime(*RUNTIME, peer.target, Path(folder) / 'usage.db')
                try:
                    request = self.runtime.project_request(build_request(self.session.harness, self.session.session_id))
                    with self.assertRaises(ForwardingError):
                        runtime.forward(request, json.dumps(request).encode(), 's', 'r')
                    self.assertEqual(len(peer.calls), 1)
                finally:
                    runtime.close()

    def test_timeout_holds_reservation_and_restart_never_regenerates(self):
        with self.assertRaises(ForwardingError):
            self.direct('timeout')
        self.assertEqual(len(self.mock.calls), 1)
        self.assertEqual(self.runtime.ledger.records()[0]['status'], 'unresolved')
        self.runtime.close()
        self.runtime = MockForwardingRuntime(*RUNTIME, self.mock.target, self.home / 'surface.db')
        self.session.runtime = self.runtime
        with self.assertRaises(ForwardingError):
            self.runtime.forward(self.request(), json.dumps(self.request()).encode(), 's', 'after_restart')
        self.assertEqual(len(self.mock.calls), 1)

    def test_tls_certificate_mismatch_never_sends_authentication(self):
        with tempfile.TemporaryDirectory() as folder, KimiMock(folder) as wrong_ca:
            self.runtime.target = MockTarget(self.mock.target.url, wrong_ca.ca_file)
            with self.assertRaises(ForwardingError):
                self.direct('valid')
            self.assertEqual(self.mock.calls, [])

    def test_tier_zero_three_rpm_and_concurrency_one_real_forwarder(self):
        request = self.request()
        for i in range(3):
            self.runtime.forward(request, json.dumps(request).encode(), 's', str(i))
        with self.assertRaises(ForwardingError) as error:
            self.runtime.forward(request, json.dumps(request).encode(), 's', 'four')
        self.assertEqual(error.exception.code, 'rate_limited')
        self.assertEqual(len(self.mock.calls), 3)
        self.assertEqual(self.mock.max_active, 1)
        self.assertEqual(self.mock.rejections, [])

    def test_two_concurrent_forwards_only_one_upstream_request(self):
        from concurrent.futures import ThreadPoolExecutor
        self.mock.responses = ['delay']
        request = self.request()
        wire = json.dumps(request).encode()
        with ThreadPoolExecutor(2) as pool:
            first = pool.submit(self.runtime.forward, request, wire, 's', 'first')
            self.assertTrue(self.mock.started.wait(10))
            with self.assertRaises(ForwardingError) as error:
                self.runtime.forward(request, wire, 's', 'second')
            self.assertEqual(error.exception.code, 'concurrency_limited')
            self.assertEqual(first.result()['model'], 'kimi-k3')
        self.assertEqual(len(self.mock.calls), 1)
        self.assertEqual(self.mock.max_active, 1)


def main():
    global RUNTIME
    parser = argparse.ArgumentParser()
    for name in ('hermes-source', 'hermes-python', 'hermes-site-packages'):
        parser.add_argument('--' + name, required=True)
    parser.add_argument('--report', type=Path)
    parser.add_argument('--test', action='append')
    args = parser.parse_args()
    RUNTIME = (args.hermes_source, args.hermes_python, args.hermes_site_packages)
    suite = (unittest.TestSuite(ForwardingRuntimeTests(name) for name in args.test) if args.test
             else unittest.defaultTestLoader.loadTestsFromTestCase(ForwardingRuntimeTests))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {'gate_a_runtime_tests': result.testsRun, 'failures': len(result.failures), 'errors': len(result.errors),
              'skips': len(result.skipped), 'actual_sdk_measurements': MEASUREMENTS, 'real_kimi_calls': 0}
    if args.report:
        args.report.write_text(json.dumps(report, indent=2), encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__ == '__main__':
    raise SystemExit(main())
