"""Synthetic historical evidence only; never opens the real smoke journal."""
import hashlib
import json
import sqlite3
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from pathlib import Path

from learning_os.surface.second_authorization import (
    SecondAuthorization, SecondUsageLedger, CONFIRMATION, HOLD, HISTORICAL_RESERVATION,
    HISTORICAL_REQUEST, legacy_snapshot, fingerprints_valid)
from learning_os.surface.smoke_authorization import SmokeAuthorization, ENDPOINT, CONFIRMATION as FIRST_CONFIRMATION
from learning_os.surface.projection import PIN
from learning_os.surface.usage import UsageLedger, ForwardingError

NOW = 1792010000.0
FP = {'hermes_commit': PIN, 'application': 'a' * 64, 'hermes_code': 'b' * 64,
      'dependencies': 'c' * 64, 'runtime_configuration': 'd' * 64}
PLAN = {'model': 'kimi-k3', 'reasoning_effort': 'low', 'max_completion_tokens': 1024}


def synthetic_legacy(path, extra=(), *, day='2026-10-14', cooldown=0):
    ledger = UsageLedger(path)
    ledger.db.execute('INSERT INTO kimi_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
                      (HISTORICAL_RESERVATION, 'learning-os-ponder', HISTORICAL_REQUEST, 1, day,
                       NOW - 1000, NOW - 999, 'unresolved', 2166, HOLD, None, None, 'provider_timeout'))
    for index, overrides in enumerate(extra):
        row = [str(index), 'other', 'other-' + str(index), 1, day, NOW - 1000, NOW - 999,
               'settled', 2166, 44070, 100, None, None]
        columns = ('id', 'session_id', 'request_id', 'generation', 'day', 'created', 'dispatched',
                   'status', 'body_bytes', 'reserved_micro_usd', 'cost_micro_usd', 'usage_json', 'reason')
        for key, value in overrides.items():
            row[columns.index(key)] = value
        ledger.db.execute('INSERT INTO kimi_reservations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', row)
    if cooldown:
        ledger.db.execute("INSERT INTO kimi_control VALUES('cooldown',?)", (cooldown,))
    ledger.close()
    auth = SmokeAuthorization(path)
    auth.db.execute("INSERT INTO smoke_authority VALUES(1,'consumed',?,?,?,?,?,1)",
                    ('1' * 64, '2' * 64, '3' * 64, HISTORICAL_RESERVATION, ENDPOINT))
    auth.close()
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class SecondSmokeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        self.old, self.new = self.home / 'legacy.db', self.home / 'second.db'
        self.sha = synthetic_legacy(self.old)
        self.auth = SecondAuthorization(self.new, self.old, self.sha, FP)
        self.ledger = SecondUsageLedger(self.new, self.old, self.sha, FP, clock=lambda: NOW)
        self.request = 'fresh-request'
        self.wire = json.dumps(PLAN).encode()

    def tearDown(self):
        self.auth.close()
        self.ledger.close()
        self.assertEqual(hashlib.sha256(self.old.read_bytes()).hexdigest(), self.sha)
        self.temp.cleanup()

    def arm(self):
        self.ledger.grant = self.auth.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', self.request)
        return self.ledger.grant

    def reserve(self, size=2166):
        return self.ledger.reserve('learning-os-ponder', self.request, 1, size)

    def consume(self):
        self.arm()
        identity = self.reserve()
        self.auth.commit(PLAN, self.wire, identity)
        self.ledger.dispatch(identity)
        self.auth.consume(PLAN, self.wire, identity)
        return identity

    def replace_old(self, extra=(), **kwargs):
        # Only synthetic fixtures are mutated; create fresh expected evidence.
        self.old.unlink()
        self.sha = synthetic_legacy(self.old, extra, **kwargs)
        self.auth.sha = self.ledger.sha = self.sha

    def test_second_once_fresh_ids_and_immutable_old_bytes(self):
        grant = self.arm()
        identity = self.reserve()
        self.assertNotEqual(grant, '1')
        self.assertNotEqual(identity, HISTORICAL_RESERVATION)
        self.assertNotEqual(self.request, HISTORICAL_REQUEST)
        self.auth.commit(PLAN, self.wire, identity)
        self.ledger.dispatch(identity)
        self.auth.consume(PLAN, self.wire, identity)
        with self.assertRaises(ForwardingError):
            self.auth.consume(PLAN, self.wire, identity)
        self.assertEqual(legacy_snapshot(self.old, self.sha)[2]['reserved_micro_usd'], HOLD)

    def test_original_consumed_authority_cannot_reuse(self):
        # Constructor does not change this synthetic database's bytes/schema.
        auth = SmokeAuthorization(self.old)
        try:
            with self.assertRaises(ForwardingError):
                auth.authorize(PLAN, 'a' * 64, FIRST_CONFIRMATION)
            with self.assertRaises(ForwardingError):
                auth.consume(PLAN, self.wire, HISTORICAL_RESERVATION)
        finally:
            auth.close()

    def test_original_generic_guard_remains_closed(self):
        ledger = UsageLedger(self.old)
        try:
            with self.assertRaisesRegex(ForwardingError, 'concurrency_limited'):
                ledger.reserve('learning-os-ponder', 'never', 1, 2166)
        finally:
            ledger.close()

    def test_third_grant_denied_even_after_success(self):
        identity = self.consume()
        self.ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 100})
        with self.assertRaisesRegex(ForwardingError, 'authorization_spent'):
            self.auth.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', 'third')

    def test_maximum_combined_reservation(self):
        self.arm()
        self.reserve(2560)
        metadata = json.loads(self.auth.db.execute("SELECT metadata FROM second_audit WHERE phase='reserved'").fetchone()[0])
        self.assertEqual(metadata['session_exposure_micro_usd'], 91686)
        self.assertEqual(metadata['daily_exposure_micro_usd'], 91686)
        self.assertEqual(metadata['daily_count_bound'], 2)

    def test_cross_day_carries_full_unknown_hold_and_count(self):
        self.replace_old(day='2026-10-13')
        self.arm()
        self.reserve(2560)
        metadata = json.loads(self.auth.db.execute("SELECT metadata FROM second_audit WHERE phase='reserved'").fetchone()[0])
        self.assertEqual(metadata['daily_exposure_micro_usd'], 91686)
        self.assertEqual(metadata['daily_count_bound'], 2)

    def test_session_overspending_before_reservation(self):
        self.replace_old([{'session_id': 'learning-os-ponder', 'cost_micro_usd': 200000}])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'budget_exceeded'):
            self.reserve()
        self.assertEqual(self.ledger.records(), [])

    def test_day_budget_includes_cross_day_hold(self):
        self.replace_old([{'cost_micro_usd': 950000, 'day': '2026-10-14'}], day='2026-10-13')
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'budget_exceeded'):
            self.reserve()

    def test_daily_count_carries_old_dispatch_across_midnight(self):
        self.replace_old([{'day': '2026-10-14'} for _ in range(17)], day='2026-10-13')
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'budget_exceeded'):
            self.reserve()

    def test_rpm_and_cooldown_preserved(self):
        self.replace_old([{'dispatched': NOW - 1} for _ in range(3)])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'rate_limited'):
            self.reserve()

    def test_persistent_cooldown_preserved(self):
        self.replace_old(cooldown=NOW + 10)
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'rate_limited'):
            self.reserve()

    def test_other_unresolved_hold_not_exempted(self):
        self.replace_old([{'status': 'unresolved', 'cost_micro_usd': None}])
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'concurrency_limited'):
            self.reserve()

    def test_missing_authority_cannot_reserve(self):
        with self.assertRaises(ForwardingError):
            self.reserve()

    def test_missing_certification_or_wrong_fingerprint(self):
        self.assertFalse(fingerprints_valid({'application': 'a' * 64}))
        self.arm()
        self.ledger.fingerprints = {**FP, 'application': 'f' * 64}
        with self.assertRaises(ForwardingError):
            self.reserve()

    def test_fingerprint_mismatch_prevents_consumption(self):
        self.arm()
        identity = self.reserve()
        self.auth.commit(PLAN, self.wire, identity)
        self.ledger.dispatch(identity)
        self.auth.fingerprints = {**FP, 'application': 'f' * 64}
        with self.assertRaises(ForwardingError):
            self.auth.consume(PLAN, self.wire, identity)

    def test_unexpected_history_hash_denies(self):
        with self.assertRaises(ForwardingError):
            legacy_snapshot(self.old, 'f' * 64)

    def test_original_request_or_different_session_denies(self):
        for session, request in [('learning-os-ponder', HISTORICAL_REQUEST), ('other', self.request)]:
            with self.assertRaises(ForwardingError):
                self.auth.authorize(PLAN, CONFIRMATION, session, request)

    def test_no_automatic_reauthorization_after_crash_at_any_stage(self):
        self.arm()
        def denied():
            other = SecondAuthorization(self.new, self.old, self.sha, FP)
            try:
                with self.assertRaises(ForwardingError):
                    other.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', 'restarted')
            finally:
                other.close()
        denied()  # authorized but crashed before reservation
        identity = self.reserve()
        denied()  # reserved but not committed
        with self.assertRaises(ForwardingError):
            self.reserve()
        self.auth.commit(PLAN, self.wire, identity)
        denied()
        self.ledger.dispatch(identity)
        self.auth.consume(PLAN, self.wire, identity)
        self.ledger.unresolved(identity, 'provider_timeout')
        denied()
        self.assertEqual(self.ledger.records()[0]['status'], 'unresolved')

    def test_out_of_order_altered_wire_and_identity_fail_closed(self):
        self.arm()
        identity = self.reserve()
        with self.assertRaises(ForwardingError):
            self.auth.consume(PLAN, self.wire, identity)
        self.auth.commit(PLAN, self.wire, identity)
        with self.assertRaises(ForwardingError):
            self.auth.consume(PLAN, self.wire, identity)
        self.ledger.dispatch(identity)
        for wire, key in [(self.wire + b' ', identity), (self.wire, 'other')]:
            with self.assertRaises(ForwardingError):
                self.auth.consume(PLAN, wire, key)

    def test_audit_and_authority_cannot_be_reset(self):
        self.consume()
        for sql in ['DELETE FROM second_audit', "UPDATE second_audit SET phase='released'",
                    'DELETE FROM second_authority', "UPDATE second_authority SET status='authorized'",
                    "UPDATE second_authority SET request_id='third'"]:
            with self.assertRaises(sqlite3.IntegrityError):
                self.auth.db.execute(sql)

    def test_competing_authorizations_have_one_winner(self):
        outcomes = []
        def compete(index):
            auth = SecondAuthorization(self.new, self.old, self.sha, FP)
            try:
                outcomes.append(auth.authorize(PLAN, CONFIRMATION, 'learning-os-ponder', str(index)))
            except ForwardingError:
                outcomes.append(None)
            finally:
                auth.close()
        threads = [threading.Thread(target=compete, args=(i,)) for i in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sum(v is not None for v in outcomes), 1)

    def test_competing_reservations_have_one_winner(self):
        grant = self.arm()
        outcomes = []
        def compete():
            ledger = SecondUsageLedger(self.new, self.old, self.sha, FP, clock=lambda: NOW)
            ledger.grant = grant
            try:
                outcomes.append(ledger.reserve('learning-os-ponder', self.request, 1, 2166))
            except ForwardingError:
                outcomes.append(None)
            finally:
                ledger.close()
        threads = [threading.Thread(target=compete) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sum(v is not None for v in outcomes), 1)

    def test_competing_consumers_have_one_winner(self):
        grant = self.arm()
        identity = self.reserve()
        self.auth.commit(PLAN, self.wire, identity)
        self.ledger.dispatch(identity)
        outcomes = []
        def consume():
            auth = SecondAuthorization(self.new, self.old, self.sha, FP, grant)
            try:
                auth.consume(PLAN, self.wire, identity)
                outcomes.append(True)
            except ForwardingError:
                outcomes.append(False)
            finally:
                auth.close()
        threads = [threading.Thread(target=consume) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(outcomes.count(True), 1)

    def test_1024_output_and_request_budget_unchanged(self):
        self.assertEqual(self.ledger.completion_limit, 1024)
        self.arm()
        with self.assertRaisesRegex(ForwardingError, 'request_too_large'):
            self.reserve(2561)

    def test_cancelled_confirmation_does_not_create_grant(self):
        with self.assertRaises(ForwardingError):
            self.auth.authorize(PLAN, 'yes', 'learning-os-ponder', self.request)
        self.assertEqual(self.auth.db.execute('SELECT count(*) FROM second_authority').fetchone()[0], 0)
        self.assertEqual(self.ledger.records(), [])

    def test_legacy_alias_cannot_be_used_as_writable_sidecar(self):
        with self.assertRaises(ForwardingError):
            SecondAuthorization(self.old, self.old, self.sha, FP)
        with self.assertRaises(ForwardingError):
            SecondUsageLedger(self.old, self.old, self.sha, FP)

    def test_unknown_accounting_shape_fails_closed(self):
        self.replace_old([{'cost_micro_usd': -1}])
        with self.assertRaisesRegex(ForwardingError, 'usage_unknown'):
            self.arm()

    def test_non_quiescent_historical_journal_refused(self):
        marker = Path(str(self.old) + '-wal')
        marker.write_bytes(b'synthetic-not-a-real-wal')
        try:
            with self.assertRaises(ForwardingError):
                self.arm()
        finally:
            marker.unlink()

    def test_changed_plan_prevents_consumption(self):
        self.arm()
        identity = self.reserve()
        self.auth.commit(PLAN, self.wire, identity)
        self.ledger.dispatch(identity)
        with self.assertRaises(ForwardingError):
            self.auth.consume({**PLAN, 'reasoning_effort': 'max'}, self.wire, identity)

    def test_launcher_requires_live_capability_three_flags_and_tty(self):
        from learning_os.surface.second_launcher import preflight
        from learning_os.surface.second_transport import _SecondPermit
        args = SimpleNamespace(authorize_second_smoke=True, acknowledge_retained_hold=True,
                               acknowledge_application_bound=True, state_directory=self.home)
        with self.assertRaisesRegex(RuntimeError, 'second_smoke_not_authorized'):
            preflight(args, {'fingerprints': FP})
        for field in ('authorize_second_smoke', 'acknowledge_retained_hold', 'acknowledge_application_bound'):
            setattr(args, field, False)
            with self.assertRaisesRegex(RuntimeError, 'second_smoke_not_authorized'):
                preflight(args, _SecondPermit(FP))
            setattr(args, field, True)
        with patch('learning_os.surface.second_launcher.sys.stdin.isatty', return_value=False):
            with self.assertRaisesRegex(RuntimeError, 'interactive_authorization_required'):
                preflight(args, _SecondPermit(FP))

    def test_launcher_fixed_path_and_no_existing_sidecar(self):
        from learning_os.surface.second_launcher import preflight
        from learning_os.surface.second_transport import _SecondPermit
        args = SimpleNamespace(authorize_second_smoke=True, acknowledge_retained_hold=True,
                               acknowledge_application_bound=True, state_directory=self.home)
        with patch('learning_os.surface.second_launcher.sys.stdin.isatty', return_value=True):
            with self.assertRaisesRegex(RuntimeError, 'fixed_smoke_journal_required'):
                preflight(args, _SecondPermit(FP))
            # Production path guard tested against a wholly synthetic project.
            state = self.home / '.learning-os-gate-b'
            state.mkdir()
            (state / 'second.sqlite3').write_bytes(b'crash-before-authorize')
            args.state_directory = state
            with patch('learning_os.surface.second_launcher.PROJECT', self.home), patch('learning_os.surface.second_launcher.legacy_snapshot'):
                with self.assertRaisesRegex(RuntimeError, 'second_smoke_already_started'):
                    preflight(args, _SecondPermit(FP))

    def test_guard_allows_only_read_only_original_connection(self):
        from learning_os.surface.kimi_forwarder import SmokeGuard
        payload = {'mode': 'smoke_mock', 'mock_port': 1, 'journal': str(self.new),
                   'authorization_ordinal': 2, 'historical_journal': str(self.old)}
        guard = SmokeGuard(self.home, self.home / 'source', self.home / 'deps', self.home, payload)
        guard.audit('sqlite3.connect', (self.old.as_uri() + '?mode=ro',))
        guard.audit('open', (str(self.old), 'rb', 0))
        for event, args in [('sqlite3.connect', (str(self.old),)),
                            ('sqlite3.connect', (self.old.as_uri() + '?mode=rw',)),
                            ('open', (str(self.old), 'wb', 0))]:
            with self.assertRaises(PermissionError):
                guard.audit(event, args)

    def test_guard_refuses_key_until_irreversible_consumption(self):
        from learning_os.surface.kimi_forwarder import SmokeGuard
        payload = {'mode': 'smoke_mock', 'mock_port': 1, 'journal': str(self.new),
                   'authorization_ordinal': 2, 'historical_journal': str(self.old)}
        guard = SmokeGuard(self.home, self.home / 'source', self.home / 'deps', self.home, payload)
        with self.assertRaises(PermissionError):
            guard.audit('open', (str(guard.credential), 'r', 0))

    def test_accounting_audit_is_atomic_on_storage_failure(self):
        self.arm()
        identity = self.reserve()
        with patch('learning_os.surface.second_authorization.audit', side_effect=sqlite3.OperationalError('synthetic disk failure')):
            with self.assertRaises(sqlite3.OperationalError):
                self.ledger.dispatch(identity)
        self.assertEqual(self.ledger.records()[0]['status'], 'reserved')

    def test_uncertain_usage_does_not_release_reservation(self):
        identity = self.consume()
        with self.assertRaises(ForwardingError):
            self.ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 2000})
        self.assertEqual(self.ledger.records()[0]['status'], 'unresolved')
        self.assertEqual(self.ledger.records()[0]['reserved_micro_usd'], HOLD)


if __name__ == '__main__':
    unittest.main()
