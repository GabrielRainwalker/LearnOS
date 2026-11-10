import json
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.usage import UsageLedger, ForwardingError, cost_usage, reservation_cost


class UsageTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'surface.db'
        self.now = 1791900000.0
        self.ledger = UsageLedger(self.path, clock=lambda: self.now)

    def tearDown(self):
        self.ledger.close()
        self.temp.cleanup()

    def reserve(self, name='r', size=2300):
        return self.ledger.reserve('s', name, 1, size)

    def complete(self, name):
        identity = self.reserve(name)
        self.ledger.dispatch(identity)
        self.ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 1400,
                                     'total_tokens': 2000, 'prompt_tokens_details': {'cached_tokens': 100, 'cache_write_tokens': 200},
                                     'completion_tokens_details': {'reasoning_tokens': 1200}})
        return identity

    def test_maximum_reservation_covers_input_allowance_and_all_output(self):
        self.assertEqual(reservation_cost(4096), 46080)
        self.assertLess(reservation_cost(4096), 50000)

    def test_oversize_never_truncates_or_reserves(self):
        with self.assertRaises(ForwardingError):
            self.reserve(size=4097)
        self.assertEqual(self.ledger.records(), [])

    def test_cache_partitions_and_reasoning_not_double_billed(self):
        record = cost_usage({'prompt_tokens': 600, 'completion_tokens': 1400, 'total_tokens': 2000,
                             'prompt_tokens_details': {'cached_tokens': 100, 'cache_write_tokens': 200},
                             'completion_tokens_details': {'reasoning_tokens': 1200}})
        self.assertEqual(record['cost_micro_usd'], 22530)
        self.assertEqual(record['reasoning_tokens'], 1200)

    def test_missing_cache_or_reasoning_is_explicit(self):
        record = cost_usage({'prompt_tokens': 600, 'completion_tokens': 1400})
        self.assertIsNone(record['reasoning_tokens'])
        self.assertFalse(record['cache_breakdown_known'])
        self.assertEqual(record['cost_micro_usd'], 22800)

    def test_top_level_cache_discount_is_preserved_with_unknown_writes(self):
        record = cost_usage({'prompt_tokens': 600, 'completion_tokens': 1400, 'cached_tokens': 100})
        self.assertEqual(record['cached_tokens'], 100)
        self.assertEqual(record['cost_micro_usd'], 22530)
        self.assertTrue(record['cache_read_known'])
        self.assertFalse(record['cache_write_known'])

    def test_negative_boolean_conflicting_and_missing_usage_denied(self):
        for usage in ({}, {'prompt_tokens': True, 'completion_tokens': 1},
                      {'prompt_tokens': -1, 'completion_tokens': 1},
                      {'prompt_tokens': 1, 'completion_tokens': 1, 'total_tokens': 3},
                      {'prompt_tokens': 1, 'completion_tokens': 1, 'prompt_tokens_details': {'cached_tokens': 2}},
                      {'prompt_tokens': 1, 'completion_tokens': 1, 'cached_tokens': 1, 'prompt_tokens_details': {'cached_tokens': 0}}):
            with self.subTest(usage=usage), self.assertRaises(ForwardingError):
                cost_usage(usage)

    def test_duplicate_generation_cannot_reserve_twice(self):
        self.complete('r')
        self.now += 21
        with self.assertRaises(ForwardingError):
            self.reserve()

    def test_concurrency_one_and_restart_holds_reservation(self):
        identity = self.reserve()
        self.ledger.dispatch(identity)
        self.ledger.close()
        self.ledger = UsageLedger(self.path, clock=lambda: self.now)
        with self.assertRaises(ForwardingError):
            self.reserve('other')
        self.assertEqual(self.ledger.records()[0]['reserved_micro_usd'], reservation_cost(2300))

    def test_uncertain_response_persists_and_pauses(self):
        identity = self.reserve()
        self.ledger.dispatch(identity)
        self.ledger.unresolved(identity, 'provider_timeout')
        self.ledger.close()
        self.ledger = UsageLedger(self.path, clock=lambda: self.now)
        with self.assertRaises(ForwardingError):
            self.reserve('other')
        self.assertEqual(self.ledger.records()[0]['status'], 'unresolved')

    def test_tier_zero_three_rpm_rolling_window(self):
        for i in range(3):
            self.complete(str(i))
        with self.assertRaises(ForwardingError) as error:
            self.reserve('fourth')
        self.assertEqual(error.exception.code, 'rate_limited')
        self.now += 60.01
        self.complete('fourth')

    def test_429_cooldown_survives_restart_without_retry(self):
        identity = self.reserve()
        self.ledger.dispatch(identity)
        self.ledger.rate_limited(identity, 120)
        self.ledger.close()
        self.ledger = UsageLedger(self.path, clock=lambda: self.now)
        with self.assertRaises(ForwardingError) as error:
            self.reserve('next')
        self.assertEqual(error.exception.code, 'rate_limited')
        self.now += 121
        self.complete('next')

    def test_session_budget_is_persistent_not_process_scoped(self):
        for i in range(10):
            self.complete(str(i))
            self.now += 61
        self.ledger.close()
        self.ledger = UsageLedger(self.path, clock=lambda: self.now)
        with self.assertRaises(ForwardingError) as error:
            self.reserve('over')
        self.assertEqual(error.exception.code, 'budget_exceeded')

    def test_daily_request_limit_includes_dispatched_failures(self):
        for i in range(18):
            identity = self.ledger.reserve(str(i), str(i), 1, 2300)
            self.ledger.dispatch(identity)
            self.ledger.rate_limited(identity, 0)
            self.now += 61
        with self.assertRaises(ForwardingError):
            self.ledger.reserve('new', 'over', 1, 2300)

    def test_usage_beyond_reservation_is_accounted_and_pauses(self):
        identity = self.reserve()
        self.ledger.dispatch(identity)
        with self.assertRaises(ForwardingError):
            self.ledger.settle(identity, {'prompt_tokens': 10000, 'completion_tokens': 2048})
        self.assertEqual(self.ledger.records()[0]['status'], 'unresolved')
        self.assertGreater(self.ledger.records()[0]['cost_micro_usd'], reservation_cost(2300))

    def test_day_rollover_does_not_release_uncertain_cost(self):
        identity = self.reserve()
        self.ledger.dispatch(identity)
        self.ledger.unresolved(identity, 'provider_timeout')
        self.now += 86400
        with self.assertRaises(ForwardingError):
            self.reserve('next_day')

    def test_two_concurrent_reservations_only_one_wins(self):
        from concurrent.futures import ThreadPoolExecutor
        def attempt(name):
            try:
                return self.reserve(name)
            except ForwardingError:
                return None
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(attempt, ['a', 'b']))
        self.assertEqual(sum(value is not None for value in results), 1)

    def test_daily_dollar_limit_is_shared_across_sessions_and_persisted(self):
        for index in range(4):
            identity = self.ledger.reserve(str(index), str(index), 1, 4096)
            self.ledger.dispatch(identity)
            self.ledger.settle(identity, {'prompt_tokens': 5000, 'completion_tokens': 2048})
            self.now += 61
        # Exercise the independent daily-money check with known prior spending.
        self.ledger.db.execute('UPDATE kimi_reservations SET cost_micro_usd=249000')
        self.ledger.close()
        self.ledger = UsageLedger(self.path, clock=lambda: self.now)
        with self.assertRaises(ForwardingError) as error:
            self.ledger.reserve('another', 'over', 1, 2300)
        self.assertEqual(error.exception.code, 'budget_exceeded')

    def test_malformed_generation_and_invalid_cooldown_fail_safely(self):
        for value in (True, 0, 3, '1'):
            with self.assertRaises(ForwardingError):
                self.ledger.reserve('s', 'r', value, 2300)
        identity = self.reserve()
        self.ledger.dispatch(identity)
        self.ledger.rate_limited(identity, float('nan'))
        self.assertEqual(self.ledger.db.execute("SELECT value FROM kimi_control WHERE name='cooldown'").fetchone()[0], self.now + 60)
