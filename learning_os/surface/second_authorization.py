"""One additive smoke grant. The historical journal is exclusively read-only.

This is not reconciliation: the old unknown hold is carried into every window.
The fixed production sidecar is never replaced or rearmed by the launcher.
"""
import hashlib
import json
import sqlite3
import uuid
import math
from pathlib import Path
from datetime import datetime

from learning_os.surface.smoke_authorization import ENDPOINT, digest, billing_preflight, OUTPUT_LIMIT
from learning_os.surface.usage import ForwardingError, UsageLedger
from learning_os.surface.projection import PIN

HISTORICAL_SHA = '6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7'
HISTORICAL_RESERVATION = '5b18463b09564d57bad48cb4988d807d'
HISTORICAL_REQUEST = '9107f78ee949340e077e180c742da306d161b98017f03988'
HOLD = 44070
CONFIRMATION = 'AUTHORIZE SECOND KIMI REQUEST; RETAIN USD 0.044070 UNKNOWN HOLD; APPLICATION BOUND ONLY; NO INVOICE GUARANTEE'


def fingerprints_valid(value):
    return (isinstance(value, dict) and value.get('hermes_commit') == PIN
            and {'application', 'hermes_code', 'dependencies', 'runtime_configuration'} <= value.keys()
            and all(isinstance(v, str) and len(v) in (40, 64)
                    and all(c in '0123456789abcdef' for c in v) for v in value.values()))


def legacy_snapshot(path, expected_sha):
    path = Path(path).absolute()
    if path.resolve() != path or any(p.lower() in ('profiles', '.hermes') for p in path.parts):
        raise ForwardingError('request_not_admitted')
    if any(Path(str(path) + suffix).exists() for suffix in ('-wal', '-shm', '-journal')):
        raise ForwardingError('request_not_admitted')
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    if before != expected_sha:
        raise ForwardingError('request_not_admitted')
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    try:
        db.execute('PRAGMA query_only=ON')
        authorities = [dict(r) for r in db.execute('SELECT * FROM smoke_authority')]
        rows = [dict(r) for r in db.execute('SELECT * FROM kimi_reservations')]
        control = dict(db.execute('SELECT name,value FROM kimi_control'))
    finally:
        db.close()
    if hashlib.sha256(path.read_bytes()).hexdigest() != before:
        raise ForwardingError('request_not_admitted')
    if len(authorities) != 1:
        raise ForwardingError('authorization_missing')
    authority = authorities[0]
    original = next((r for r in rows if r['id'] == HISTORICAL_RESERVATION), None)
    if (authority['id'] != 1 or authority['status'] != 'consumed' or authority['endpoint'] != ENDPOINT
            or authority['acknowledged'] != 1 or authority['reservation'] != HISTORICAL_RESERVATION
            or not original or original['request_id'] != HISTORICAL_REQUEST
            or original['status'] != 'unresolved' or original['reserved_micro_usd'] != HOLD
            or original['cost_micro_usd'] is not None or original['usage_json'] is not None
            or original['reason'] != 'provider_timeout' or original['dispatched'] is None):
        raise ForwardingError('request_not_admitted')
    validate_accounting(rows, control)
    return rows, control, original


def validate_accounting(rows, control):
    for row in rows:
        if (row['status'] not in ('reserved', 'dispatched', 'unresolved', 'settled', 'rejected')
                or type(row['reserved_micro_usd']) is not int or row['reserved_micro_usd'] <= 0
                or row['cost_micro_usd'] is not None and (type(row['cost_micro_usd']) is not int or row['cost_micro_usd'] < 0)
                or not isinstance(row['session_id'], str) or not row['session_id']
                or not isinstance(row['request_id'], str) or not row['request_id']
                or row['dispatched'] is not None and (type(row['dispatched']) not in (int, float) or not math.isfinite(row['dispatched']))
                or row['status'] == 'settled' and row['cost_micro_usd'] is None):
            raise ForwardingError('usage_unknown')
        try:
            if datetime.fromisoformat(row['day']).date().isoformat() != row['day']:
                raise ValueError()
        except (TypeError, ValueError):
            raise ForwardingError('usage_unknown') from None
    if any(type(v) not in (int, float) or not math.isfinite(v) or v < 0 for v in control.values()):
        raise ForwardingError('usage_unknown')


def audit(db, phase, grant, *, _scope='second', **fields):
    # Fixed application metadata only: no provider prose, credentials or plan.
    if _scope not in ('second', 'third'):
        raise ForwardingError('authorization_missing')
    db.execute(f'INSERT INTO {_scope}_audit(phase,grant_id,metadata) VALUES(?,?,?)',
               (phase, grant, json.dumps(fields, sort_keys=True, allow_nan=False)))


class SecondAuthorization:
    scope, ordinal, confirmation = 'second', 2, CONFIRMATION

    def history_snapshot(self):
        return legacy_snapshot(self.legacy, self.sha)

    def __init__(self, journal, legacy, historical_sha, fingerprints, grant=None):
        if (self.scope, self.ordinal) not in (('second', 2), ('third', 3)):
            raise ForwardingError('authorization_missing')
        if not fingerprints_valid(fingerprints):
            raise ForwardingError('authorization_missing')
        self.legacy, self.sha, self.fingerprints, self.grant = Path(legacy), historical_sha, fingerprints, grant
        if (Path(journal).resolve() != Path(journal).absolute()
                or Path(journal).resolve() == self.legacy.resolve()):
            raise ForwardingError('request_not_admitted')
        self.db = sqlite3.connect(journal, isolation_level=None, timeout=10)
        self.db.row_factory = sqlite3.Row
        schema = '''
            CREATE TABLE IF NOT EXISTS second_authority(
              id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL UNIQUE CHECK(ordinal=2), status TEXT NOT NULL,
              plan_hash TEXT NOT NULL, fingerprint TEXT NOT NULL, historical_sha TEXT NOT NULL,
              session_id TEXT NOT NULL, request_id TEXT UNIQUE NOT NULL, endpoint TEXT NOT NULL,
              wire_hash TEXT, reservation TEXT UNIQUE, acknowledged INTEGER NOT NULL CHECK(acknowledged=1));
            CREATE TABLE IF NOT EXISTS second_audit(
              sequence INTEGER PRIMARY KEY AUTOINCREMENT, phase TEXT NOT NULL,
              grant_id TEXT NOT NULL, metadata TEXT NOT NULL);
            CREATE TRIGGER IF NOT EXISTS second_audit_no_update BEFORE UPDATE ON second_audit
              BEGIN SELECT RAISE(ABORT,'immutable_audit'); END;
            CREATE TRIGGER IF NOT EXISTS second_audit_no_delete BEFORE DELETE ON second_audit
              BEGIN SELECT RAISE(ABORT,'immutable_audit'); END;
            CREATE TRIGGER IF NOT EXISTS second_authority_no_delete BEFORE DELETE ON second_authority
              BEGIN SELECT RAISE(ABORT,'immutable_authority'); END;
            CREATE TRIGGER IF NOT EXISTS second_authority_identity BEFORE UPDATE ON second_authority
              WHEN NEW.id!=OLD.id OR NEW.ordinal!=OLD.ordinal OR NEW.plan_hash!=OLD.plan_hash
                OR NEW.fingerprint!=OLD.fingerprint OR NEW.historical_sha!=OLD.historical_sha
                OR NEW.session_id!=OLD.session_id OR NEW.request_id!=OLD.request_id
                OR NEW.endpoint!=OLD.endpoint OR NEW.acknowledged!=OLD.acknowledged
                OR NOT ((OLD.status='authorized' AND NEW.status='committed')
                     OR (OLD.status='committed' AND NEW.status='consumed'))
              BEGIN SELECT RAISE(ABORT,'immutable_authority'); END;
        '''
        self.db.executescript(schema.replace('second_', self.scope + '_').replace('ordinal=2', f'ordinal={self.ordinal}'))

    def close(self):
        self.db.close()

    def authorize(self, plan, confirmation, session_id, request_id):
        old, _, original = self.history_snapshot()
        if (confirmation != self.confirmation or session_id != original['session_id']
                or not isinstance(request_id, str) or not 0 < len(request_id) <= 128
                or request_id in {r['request_id'] for r in old}):
            raise ForwardingError('authorization_missing')
        self.db.execute('BEGIN IMMEDIATE')
        try:
            self.grant = uuid.uuid4().hex
            self.db.execute(f"INSERT INTO {self.scope}_authority VALUES(?,{self.ordinal},'authorized',?,?,?,?,?,?,NULL,NULL,1)",
                            (self.grant, digest(plan), digest(self.fingerprints), self.sha, session_id, request_id, ENDPOINT))
            audit(self.db, 'authorized', self.grant, _scope=self.scope, fingerprint=digest(self.fingerprints),
                  historical_sha=self.sha, original_reservation=HISTORICAL_RESERVATION,
                  held_micro_usd=HOLD, request_id=request_id)
            self.db.execute('COMMIT')
            return self.grant
        except sqlite3.IntegrityError:
            self.db.execute('ROLLBACK')
            raise ForwardingError('authorization_spent') from None
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def transition(self, status, plan, wire, reservation):
        self.history_snapshot()
        self.db.execute('BEGIN IMMEDIATE')
        try:
            row = self.db.execute(f'SELECT * FROM {self.scope}_authority WHERE id=?', (self.grant,)).fetchone()
            expected = 'authorized' if status == 'committed' else 'committed'
            ledger = self.db.execute('SELECT * FROM kimi_reservations WHERE id=?', (reservation,)).fetchone()
            wire_hash = hashlib.sha256(wire).hexdigest()
            if (not row or row['status'] != expected or row['plan_hash'] != digest(plan)
                    or row['fingerprint'] != digest(self.fingerprints) or row['historical_sha'] != self.sha
                    or row['endpoint'] != ENDPOINT or row['acknowledged'] != 1
                    or not ledger or ledger['status'] != ('reserved' if status == 'committed' else 'dispatched')
                    or ledger['request_id'] != row['request_id'] or ledger['session_id'] != row['session_id']
                    or status == 'consumed' and (row['wire_hash'] != wire_hash or row['reservation'] != reservation)):
                raise ForwardingError('authorization_spent')
            self.db.execute(f'UPDATE {self.scope}_authority SET status=?,wire_hash=?,reservation=? WHERE id=?',
                            (status, wire_hash, reservation, self.grant))
            audit(self.db, status, self.grant, _scope=self.scope, reservation=reservation, wire_hash=wire_hash)
            self.db.execute('COMMIT')
        except BaseException:
            self.db.execute('ROLLBACK')
            raise

    def commit(self, plan, wire, reservation):
        self.transition('committed', plan, wire, reservation)

    def consume(self, plan, wire, reservation):
        self.transition('consumed', plan, wire, reservation)


class SecondUsageLedger(UsageLedger):
    """Exception only for the bound historical hold and the sole ordinal-2 grant."""
    scope = 'second'

    def history_snapshot(self):
        return legacy_snapshot(self.legacy, self.sha)

    def __init__(self, path, legacy, historical_sha, fingerprints, **kwargs):
        if self.scope not in ('second', 'third'):
            raise ForwardingError('authorization_missing')
        if Path(path).resolve() != Path(path).absolute() or Path(path).resolve() == Path(legacy).resolve():
            raise ForwardingError('request_not_admitted')
        self.legacy, self.sha, self.fingerprints = legacy, historical_sha, fingerprints
        super().__init__(path, completion_limit=OUTPUT_LIMIT,
                         reservation_rule=lambda size: billing_preflight(size, acknowledged=True, clock=self.clock), **kwargs)
        self.grant = None

    def reserve(self, session_id, request_id, generation, size):
        amount = self.reservation_rule(size)
        if generation != 1 or type(generation) is not int or not fingerprints_valid(self.fingerprints):
            raise ForwardingError('request_not_admitted')
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                old, control, original = self.history_snapshot()
                auth = self.db.execute(f'SELECT * FROM {self.scope}_authority WHERE id=?', (self.grant,)).fetchone()
                if (not auth or auth['status'] != 'authorized' or auth['fingerprint'] != digest(self.fingerprints)
                        or auth['historical_sha'] != self.sha or auth['session_id'] != session_id
                        or auth['request_id'] != request_id or auth['endpoint'] != ENDPOINT):
                    raise ForwardingError('authorization_spent')
                if self.db.execute('SELECT 1 FROM kimi_reservations').fetchone():
                    raise ForwardingError('authorization_spent')
                if any(r['id'] != HISTORICAL_RESERVATION and r['status'] in ('reserved', 'dispatched', 'unresolved') for r in old):
                    raise ForwardingError('concurrency_limited')
                now = self.clock()
                day = datetime.fromtimestamp(now, self.zone).date().isoformat()
                if now < control.get('cooldown', 0) or sum(r['dispatched'] is not None and r['dispatched'] > now - 60 for r in old) >= 3:
                    raise ForwardingError('rate_limited')
                def charged(r):
                    return max(r['reserved_micro_usd'], r['cost_micro_usd'] or 0) if r['status'] != 'settled' else r['cost_micro_usd'] if r['cost_micro_usd'] is not None else r['reserved_micro_usd']
                session_exposure = sum(charged(r) for r in old if r['session_id'] == session_id)
                # Carry unknown legacy exposure/count across midnight, once per window.
                daily_exposure = sum(charged(r) for r in old if r['day'] == day or r['id'] == HISTORICAL_RESERVATION)
                daily_count = sum(r['dispatched'] is not None and (r['day'] == day or r['id'] == HISTORICAL_RESERVATION) for r in old)
                if not 0 < amount <= 50000 or session_exposure + amount > 250000 or daily_exposure + amount > 1000000 or daily_count >= 18:
                    raise ForwardingError('budget_exceeded')
                identity = uuid.uuid4().hex
                if identity in {r['id'] for r in old}:
                    raise ForwardingError('request_not_admitted')
                self.db.execute('INSERT INTO kimi_reservations(id,session_id,request_id,generation,day,created,status,body_bytes,reserved_micro_usd) VALUES(?,?,?,?,?,?,?,?,?)',
                                (identity, session_id, request_id, 1, day, now, 'reserved', size, amount))
                audit(self.db, 'reserved', self.grant, _scope=self.scope, reservation=identity, new_micro_usd=amount,
                      retained_micro_usd=HOLD, session_exposure_micro_usd=session_exposure + amount,
                      daily_exposure_micro_usd=daily_exposure + amount, daily_count_bound=daily_count + 1)
                self.db.execute('COMMIT')
                return identity
            except BaseException:
                self.db.execute('ROLLBACK')
                raise

    def record_outcome(self, phase, identity):
        with self.lock:
            row = self.db.execute('SELECT * FROM kimi_reservations WHERE id=?', (identity,)).fetchone()
            if row:
                audit(self.db, phase, self.grant, _scope=self.scope, reservation=identity, status=row['status'],
                      timestamp=self.clock(),
                      held_micro_usd=row['reserved_micro_usd'] if row['status'] != 'settled' else 0,
                      cost_micro_usd=row['cost_micro_usd'], reason=row['reason'])

    def dispatch(self, identity):
        self.atomic_outcome('dispatched', identity, super().dispatch, identity)

    def unresolved(self, identity, reason):
        self.atomic_outcome('unresolved', identity, super().unresolved, identity, reason)

    def settle(self, identity, usage):
        return self.atomic_outcome('accounted', identity, super().settle, identity, usage)

    def rate_limited(self, identity, retry_after):
        self.atomic_outcome('rejected', identity, super().rate_limited, identity, retry_after)

    def atomic_outcome(self, phase, identity, operation, *args):
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                result = operation(*args)
                self.record_outcome(phase, identity)
                self.db.execute('COMMIT')
                return result
            except ForwardingError:
                # Usage validation may have persisted an unresolved overrun.
                # Retain that state and its audit evidence even when withheld.
                self.record_outcome(phase, identity)
                self.db.execute('COMMIT')
                raise
            except BaseException:
                self.db.execute('ROLLBACK')
                raise
