"""Synthetic historical journals; the real journals are never writable fixtures."""
import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.third_authorization import (
    ThirdAuthorization, ThirdUsageLedger, CONFIRMATION, history_snapshot, history_digest,
    SECOND_GRANT, SECOND_REQUEST, SECOND_RESERVATION, SETTLED)
from learning_os.surface.second_authorization import SecondAuthorization, CONFIRMATION as OLD_CONFIRMATION
from learning_os.surface.smoke_authorization import digest
from learning_os.surface.usage import UsageLedger, ForwardingError, cost_usage
from tests.learning_os.test_second_smoke import synthetic_legacy, FP, PLAN

NOW = 1792098000.0


def synthetic_second(path, first, first_sha, extra=(), *, day='2026-10-15'):
    ledger = UsageLedger(path)
    usage = cost_usage({'prompt_tokens': 671, 'completion_tokens': 291, 'total_tokens': 962,
                        'prompt_tokens_details': {'cached_tokens': 0, 'cache_write_tokens': 512},
                        'completion_tokens_details': {'reasoning_tokens': 13}})
    ledger.db.execute('INSERT INTO kimi_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
        (SECOND_RESERVATION, 'learning-os-ponder', SECOND_REQUEST, 1, day, NOW-121, NOW-120,
         'settled', 2166, 44070, SETTLED, json.dumps(usage), None))
    for index, overrides in enumerate(extra):
        row = [str(index), 'other', 'other-' + str(index), 1, day, NOW-121, NOW-120,
               'settled', 2166, 44070, 100, None, None]
        columns = ('id', 'session_id', 'request_id', 'generation', 'day', 'created', 'dispatched',
                   'status', 'body_bytes', 'reserved_micro_usd', 'cost_micro_usd', 'usage_json', 'reason')
        for key, value in overrides.items():
            row[columns.index(key)] = value
        ledger.db.execute('INSERT INTO kimi_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', row)
    ledger.close()
    auth = SecondAuthorization(path, first, first_sha, FP)
    auth.db.execute("INSERT INTO second_authority VALUES(?,2,'consumed',?,?,?,?,?,?,?,?,1)",
                    (SECOND_GRANT, digest(PLAN), digest(FP), first_sha, 'learning-os-ponder',
                     SECOND_REQUEST, 'https://api.moonshot.ai/v1/chat/completions', 'f'*64, SECOND_RESERVATION))
    auth.close()
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class ThirdSmokeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        self.first, self.second, self.new = [self.home / name for name in ('surface.sqlite3', 'second.sqlite3', 'third.sqlite3')]
        self.first_sha = synthetic_legacy(self.first)
        self.second_sha = synthetic_second(self.second, self.first, self.first_sha)
        self.make()

    def make(self):
        self.sha = history_digest(self.first_sha, self.second_sha)
        self.options = {'first_sha': self.first_sha, 'second_sha': self.second_sha}
        self.auth = ThirdAuthorization(self.new, self.first, self.sha, dict(FP), **self.options)
        self.ledger = ThirdUsageLedger(self.new, self.first, self.sha, dict(FP), clock=lambda: NOW, **self.options)

    def tearDown(self):
        self.auth.close()
        self.ledger.close()
        self.assertEqual(hashlib.sha256(self.first.read_bytes()).hexdigest(), self.first_sha)
        self.assertEqual(hashlib.sha256(self.second.read_bytes()).hexdigest(), self.second_sha)
        self.temp.cleanup()

    def arm(self):
        self.grant = self.auth.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', 'third-request')
        self.ledger.grant = self.grant

    def reserve(self, size=2560):
        return self.ledger.reserve('learning-os-ponder', 'third-request', 1, size)

    def consume(self):
        self.arm()
        identity = self.reserve()
        wire = json.dumps(PLAN).encode()
        self.auth.commit(PLAN, wire, identity)
        self.ledger.dispatch(identity)
        self.auth.consume(PLAN, wire, identity)
        return identity, wire

    def replace_second(self, extra=(), **kwargs):
        self.auth.close()
        self.ledger.close()
        self.second.unlink()
        self.second_sha = synthetic_second(self.second, self.first, self.first_sha, extra, **kwargs)
        self.make()

    def test_third_once_fresh_ids_fourth_denied_after_settlement(self):
        identity, wire = self.consume()
        self.assertNotEqual(self.grant, SECOND_GRANT)
        self.assertNotEqual(identity, SECOND_RESERVATION)
        self.assertNotEqual(self.ledger.records()[0]['request_id'], SECOND_REQUEST)
        with self.assertRaises(ForwardingError):
            self.auth.consume(PLAN, wire, identity)
        self.ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 291})
        with self.assertRaises(ForwardingError):
            self.arm()
        self.assertEqual(self.auth.db.execute('SELECT ordinal FROM third_authority').fetchone()[0], 3)

    def test_prior_confirmation_never_authorizes_third(self):
        with self.assertRaises(ForwardingError):
            self.auth.authorize(PLAN, OLD_CONFIRMATION, 'learning-os-ponder', 'third-request')

    def test_prior_request_and_session_reuse_denied(self):
        for session, request in [('learning-os-ponder', SECOND_REQUEST), ('other', 'third-request')]:
            with self.assertRaises(ForwardingError):
                self.auth.authorize(PLAN, CONFIRMATION, session, request)

    def test_aggregate_current_day_and_all_time_session(self):
        self.arm()
        self.reserve()
        data = json.loads(self.auth.db.execute("SELECT metadata FROM third_audit WHERE phase='reserved'").fetchone()[0])
        self.assertEqual(data['session_exposure_micro_usd'], 98064)
        self.assertEqual(data['daily_exposure_micro_usd'], 98064)
        self.assertEqual(data['daily_count_bound'], 3)

    def test_next_day_only_unknown_hold_carries_daily_but_settled_cost_stays_in_session(self):
        self.ledger.clock = lambda: NOW+86400
        self.arm()
        self.reserve()
        data = json.loads(self.auth.db.execute("SELECT metadata FROM third_audit WHERE phase='reserved'").fetchone()[0])
        self.assertEqual(data['session_exposure_micro_usd'], 98064)
        self.assertEqual(data['daily_exposure_micro_usd'], 91686)
        self.assertEqual(data['daily_count_bound'], 2)

    def test_additional_unresolved_is_not_exempted(self):
        self.replace_second([{'status': 'unresolved', 'cost_micro_usd': None}])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'concurrency_limited'):
            self.reserve()

    def test_session_exhaustion_before_reserve(self):
        self.replace_second([{'session_id': 'learning-os-ponder', 'cost_micro_usd': 160000}])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'budget_exceeded'):
            self.reserve()
        self.assertEqual(self.ledger.records(), [])

    def test_daily_exhaustion_before_reserve(self):
        self.replace_second([{'cost_micro_usd': 950000}])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'budget_exceeded'):
            self.reserve()

    def test_daily_count_includes_both_history_files(self):
        self.replace_second([{} for _ in range(16)])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'budget_exceeded'):
            self.reserve()

    def test_three_rpm_includes_history(self):
        self.replace_second([{'dispatched': NOW-1} for _ in range(3)])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'rate_limited'):
            self.reserve()

    def test_mismatched_fingerprint_denied(self):
        self.arm()
        self.ledger.fingerprints['application'] = 'f'*64
        with self.assertRaises(ForwardingError):
            self.reserve()

    def test_changed_second_hash_denied_before_authorization(self):
        self.auth.second_sha = 'f'*64
        with self.assertRaises(ForwardingError):
            self.arm()

    def test_legacy_paths_cannot_be_writable_new_journal(self):
        for path in (self.first, self.second):
            with self.assertRaises(ForwardingError):
                ThirdAuthorization(path, self.first, self.sha, FP, **self.options)
            with self.assertRaises(ForwardingError):
                ThirdUsageLedger(path, self.first, self.sha, FP, **self.options)

    def test_crash_at_each_stage_never_rearms(self):
        self.arm()
        def rearm_denied():
            other = ThirdAuthorization(self.new, self.first, self.sha, FP, **self.options)
            try:
                with self.assertRaises(ForwardingError):
                    other.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', 'fourth-request')
            finally:
                other.close()
        rearm_denied()
        identity = self.reserve()
        rearm_denied()
        wire = json.dumps(PLAN).encode()
        self.auth.commit(PLAN, wire, identity)
        rearm_denied()
        self.ledger.dispatch(identity)
        self.auth.consume(PLAN, wire, identity)
        self.ledger.unresolved(identity, 'provider_timeout')
        rearm_denied()
        self.assertEqual(self.ledger.records()[0]['status'], 'unresolved')

    def test_immutable_grant_and_append_only_audit(self):
        self.consume()
        for sql in ('DELETE FROM third_authority', "UPDATE third_authority SET status='authorized'",
                    'DELETE FROM third_audit', "UPDATE third_audit SET phase='released'"):
            with self.assertRaises(sqlite3.IntegrityError):
                self.auth.db.execute(sql)

    def test_concurrent_consumers_one_winner(self):
        self.arm()
        identity, wire = self.reserve(), json.dumps(PLAN).encode()
        self.auth.commit(PLAN, wire, identity)
        self.ledger.dispatch(identity)
        outcomes = []
        def compete():
            other = ThirdAuthorization(self.new, self.first, self.sha, FP, self.grant, **self.options)
            try:
                other.consume(PLAN, wire, identity)
                outcomes.append(True)
            except ForwardingError:
                outcomes.append(False)
            finally:
                other.close()
        threads = [threading.Thread(target=compete) for _ in range(2)]
        for t in threads: t.start()
        for t in threads: t.join()
        self.assertEqual(outcomes.count(True), 1)

    def test_per_request_limits_unchanged(self):
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'request_too_large'):
            self.reserve(2561)

    def test_fourth_scope_is_not_supported(self):
        class Fourth(ThirdAuthorization):
            scope, ordinal = 'fourth', 4
        with self.assertRaises(ForwardingError):
            Fourth(self.new, self.first, self.sha, FP, **self.options)

    def test_competing_authorizations_and_reservations_have_one_winner(self):
        results = []
        def authorize():
            auth = ThirdAuthorization(self.new, self.first, self.sha, FP, **self.options)
            try:
                results.append(auth.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', 'third-request'))
            except ForwardingError: results.append(None)
            finally: auth.close()
        threads = [threading.Thread(target=authorize) for _ in range(2)]
        for t in threads: t.start()
        for t in threads: t.join()
        grants = [v for v in results if v is not None]
        self.assertEqual(len(grants), 1)
        results.clear()
        def reserve():
            ledger = ThirdUsageLedger(self.new, self.first, self.sha, FP, clock=lambda: NOW, **self.options)
            ledger.grant = grants[0]
            try: results.append(ledger.reserve('learning-os-ponder', 'third-request', 1, 2166))
            except ForwardingError: results.append(None)
            finally: ledger.close()
        threads = [threading.Thread(target=reserve) for _ in range(2)]
        for t in threads: t.start()
        for t in threads: t.join()
        self.assertEqual(sum(v is not None for v in results), 1)

    def test_launcher_requires_current_permit_all_flags_and_interactive_terminal(self):
        from types import SimpleNamespace
        from learning_os.surface.third_launcher import preflight
        from learning_os.surface.third_transport import _ThirdPermit
        args = SimpleNamespace(authorize_third_and_final_smoke=True, acknowledge_prior_exposure=True,
                               acknowledge_application_bound=True, state_directory=self.home)
        with self.assertRaisesRegex(RuntimeError, 'third_smoke_not_authorized'):
            preflight(args, {'third_offline_passed': True})
        for field in ('authorize_third_and_final_smoke', 'acknowledge_prior_exposure', 'acknowledge_application_bound'):
            setattr(args, field, False)
            with self.assertRaisesRegex(RuntimeError, 'third_smoke_not_authorized'):
                preflight(args, _ThirdPermit(FP))
            setattr(args, field, True)
        with patch('learning_os.surface.third_launcher.sys.stdin.isatty', return_value=False):
            with self.assertRaisesRegex(RuntimeError, 'interactive_authorization_required'):
                preflight(args, _ThirdPermit(FP))

    def test_launcher_refuses_existing_final_journal_without_rearming(self):
        from types import SimpleNamespace
        from learning_os.surface.third_launcher import preflight
        from learning_os.surface.third_transport import _ThirdPermit
        args = SimpleNamespace(authorize_third_and_final_smoke=True, acknowledge_prior_exposure=True,
                               acknowledge_application_bound=True, state_directory=self.home / '.learning-os-gate-b')
        state = args.state_directory
        state.mkdir()
        (state / 'third.sqlite3').write_bytes(b'crash-before-arm')
        with patch('learning_os.surface.third_launcher.sys.stdin.isatty', return_value=True), \
             patch('learning_os.surface.third_launcher.PROJECT', self.home), \
             patch('learning_os.surface.third_launcher.history_snapshot'):
            with self.assertRaisesRegex(RuntimeError, 'final_smoke_already_started'):
                preflight(args, _ThirdPermit(FP))

    def test_diagnostic_outcome_categories_and_http200_not_acceptance(self):
        from learning_os.surface.third_launcher import outcome_kind
        rejected = {'status': 'withheld'}
        for forwarder, expected in [({'http_status': 200, 'code': 'invalid_provider_response', 'validation_failure': 'arguments_schema'}, 'provider_response_contract_rejection'),
            ({'http_status': 200, 'code': 'invalid_provider_response', 'validation_failure': 'instruction_canonical'}, 'pedagogical_contract_rejection'),
            ({'code': 'ok', 'http_status': 200}, 'post_validation_application_failure'),
            ({'code': 'provider_unavailable', 'http_status': 403}, 'provider_http_failure'),
            ({'code': 'invalid_provider_response', 'stage': 'http_exchange'}, 'provider_transport_failure'),
            ({'code': 'invalid_provider_response', 'stage': 'response_body', 'http_status': 200}, 'provider_response_read_failure'),
            ({'code': 'provider_timeout'}, 'provider_transport_failure')]:
            self.assertEqual(outcome_kind(rejected, forwarder), expected)
        self.assertEqual(outcome_kind({'status': 'accepted'}, {'code': 'ok'}), 'accepted_by_harness')
        self.assertEqual(outcome_kind(rejected, {'code': 'ok'}, harness_rejection='wrong_phase'), 'harness_policy_rejection')

    def test_prose_diagnostic_is_presence_only_and_filtered(self):
        from learning_os.surface.response_validation import validate_tool_reply
        from learning_os.surface.smoke_diagnostics import safe_forwarder_diagnostics
        from tests.learning_os.test_response_validation import scenario, PRIVATE
        reply, _ = scenario('prose_only')
        result = {}
        self.assertIsNone(validate_tool_reply(reply, result, smoke=True, output_limit=1024, output_tokens=291))
        safe = safe_forwarder_diagnostics(result)
        self.assertTrue(safe['assistant_content_present'])
        self.assertFalse(safe['tool_calls_present'])
        self.assertNotIn(PRIVATE, json.dumps(safe))
        self.assertEqual(safe_forwarder_diagnostics({'assistant_content_present': PRIVATE}), {})


if __name__ == '__main__':
    unittest.main()
