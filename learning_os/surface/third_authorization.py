"""Fixed final ordinal-3 authority. Both prior journals are immutable inputs."""
import hashlib
import json
import sqlite3
from pathlib import Path

from learning_os.surface.second_authorization import (
    SecondAuthorization, SecondUsageLedger, legacy_snapshot, validate_accounting, HISTORICAL_SHA)
from learning_os.surface.smoke_authorization import ENDPOINT, digest
from learning_os.surface.usage import ForwardingError

SECOND_SHA = 'c31bcbbc25121ec17657677824a7ea0e1b7709b1363f3bbd60e31efb3137d8e1'
SECOND_GRANT = '0520fe7ee2a04273bbf57f9ddae7ca7e'
SECOND_RESERVATION = '16c394adf3364ad9bf9bbeaef1d97d99'
SECOND_REQUEST = 'e9d76f70acfa7b920d6bec542f7e0ba67ed2ba95fb1c07a2'
SETTLED = 6378
CONFIRMATION = 'AUTHORIZE THIRD AND FINAL KIMI REQUEST; RETAIN PRIOR EXPOSURE; NO FOURTH GRANT; APPLICATION BOUND ONLY; NO INVOICE GUARANTEE'


def history_digest(first_sha=HISTORICAL_SHA, second_sha=SECOND_SHA):
    return digest({'first': first_sha, 'second': second_sha})


def history_snapshot(first, first_sha=HISTORICAL_SHA, second_sha=SECOND_SHA):
    old, control, original = legacy_snapshot(first, first_sha)
    second = Path(first).absolute().parent / 'second.sqlite3'
    if (second.resolve() != second or any(p.lower() in ('profiles', '.hermes') for p in second.parts)
            or any(Path(str(second) + suffix).exists() for suffix in ('-wal', '-shm', '-journal'))
            or hashlib.sha256(second.read_bytes()).hexdigest() != second_sha):
        raise ForwardingError('request_not_admitted')
    db = sqlite3.connect(second.as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    try:
        db.execute('PRAGMA query_only=ON')
        auth = [dict(r) for r in db.execute('SELECT * FROM second_authority')]
        rows = [dict(r) for r in db.execute('SELECT * FROM kimi_reservations')]
        other_control = dict(db.execute('SELECT name,value FROM kimi_control'))
    finally:
        db.close()
    if hashlib.sha256(second.read_bytes()).hexdigest() != second_sha:
        raise ForwardingError('request_not_admitted')
    validate_accounting(rows, other_control)
    row = next((r for r in rows if r['id'] == SECOND_RESERVATION), None)
    if (len(auth) != 1 or auth[0]['id'] != SECOND_GRANT or auth[0]['ordinal'] != 2
            or auth[0]['status'] != 'consumed' or auth[0]['endpoint'] != ENDPOINT or auth[0]['acknowledged'] != 1
            or auth[0]['historical_sha'] != first_sha or auth[0]['reservation'] != SECOND_RESERVATION
            or auth[0]['request_id'] != SECOND_REQUEST or auth[0]['session_id'] != original['session_id']
            or not row or row['request_id'] != SECOND_REQUEST or row['session_id'] != original['session_id']
            or row['status'] != 'settled' or row['reserved_micro_usd'] != 44070 or row['cost_micro_usd'] != SETTLED
            or row['reason'] is not None or row['dispatched'] is None):
        raise ForwardingError('request_not_admitted')
    try:
        usage = json.loads(row['usage_json'])
        if any(usage.get(k) != v for k, v in {'input_tokens': 671, 'output_tokens': 291,
                'reasoning_tokens': 13, 'cached_tokens': 0, 'cache_write_tokens': 512,
                'cost_micro_usd': SETTLED}.items()):
            raise ValueError()
    except (ValueError, TypeError, AttributeError):
        raise ForwardingError('usage_unknown') from None
    combined = old + rows
    if (len({r['id'] for r in combined}) != len(combined)
            or len({r['request_id'] for r in combined}) != len(combined)):
        raise ForwardingError('request_not_admitted')
    cooldowns = {key: max(control.get(key, 0), other_control.get(key, 0)) for key in control.keys() | other_control.keys()}
    return combined, cooldowns, original


class ThirdAuthorization(SecondAuthorization):
    scope, ordinal, confirmation = 'third', 3, CONFIRMATION

    def __init__(self, journal, legacy, historical_sha, fingerprints, grant=None,
                 *, first_sha=HISTORICAL_SHA, second_sha=SECOND_SHA):
        self.first_sha, self.second_sha = first_sha, second_sha
        if (historical_sha != history_digest(first_sha, second_sha)
                or Path(journal).resolve() == (Path(legacy).absolute().parent / 'second.sqlite3').resolve()):
            raise ForwardingError('request_not_admitted')
        super().__init__(journal, legacy, historical_sha, fingerprints, grant)

    def history_snapshot(self):
        return history_snapshot(self.legacy, self.first_sha, self.second_sha)

    def authorize(self, *args, **kwargs):
        grant = super().authorize(*args, **kwargs)
        if grant == SECOND_GRANT:
            # An impossible/random collision still consumes the lifetime slot.
            raise ForwardingError('authorization_spent')
        return grant


class ThirdUsageLedger(SecondUsageLedger):
    scope = 'third'

    def __init__(self, path, legacy, historical_sha, fingerprints,
                 *, first_sha=HISTORICAL_SHA, second_sha=SECOND_SHA, **kwargs):
        self.first_sha, self.second_sha = first_sha, second_sha
        if (historical_sha != history_digest(first_sha, second_sha)
                or Path(path).resolve() == (Path(legacy).absolute().parent / 'second.sqlite3').resolve()):
            raise ForwardingError('request_not_admitted')
        super().__init__(path, legacy, historical_sha, fingerprints, **kwargs)

    def history_snapshot(self):
        return history_snapshot(self.legacy, self.first_sha, self.second_sha)
