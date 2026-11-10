"""Deterministic Gate A accounting in the existing surface journal, never mastery.

Rates verified 2026-10-13 against platform.kimi.ai/docs/pricing/chat.
Input estimate is UTF-8 body bytes + 1024 structural tokens, not a certified
provider tokenizer. Real-provider cost/limit compatibility remains a Gate B gate.
"""
import json
import math
import sqlite3
import threading
import time
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

BODY_LIMIT = 4096
COMPLETION_LIMIT = 2048
INPUT_ALLOWANCE = 1024
REASONS = frozenset({'request_too_large', 'budget_exceeded', 'rate_limited', 'concurrency_limited',
                     'usage_unknown', 'provider_timeout', 'provider_unavailable', 'invalid_provider_response',
                    'output_limit', 'mock_only_boundary', 'request_not_admitted',
                    'authorization_missing', 'authorization_spent', 'billing_not_authorized', 'pricing_review_expired', 'credential_unavailable'})


class ForwardingError(Exception):
    def __init__(self, code):
        self.code = code if code in REASONS else 'provider_unavailable'
        super().__init__(self.code)


def reservation_cost(size):
    if type(size) is not int or not 0 < size <= BODY_LIMIT:
        raise ForwardingError('request_too_large')
    return 3 * (size + INPUT_ALLOWANCE) + 15 * COMPLETION_LIMIT


def cost_usage(usage):
    def integer(value):
        if type(value) is not int or not 0 <= value <= 2_000_000:
            raise ForwardingError('usage_unknown')
        return value
    if not isinstance(usage, dict):
        raise ForwardingError('usage_unknown')
    p, o = integer(usage.get('prompt_tokens')), integer(usage.get('completion_tokens'))
    if 'total_tokens' in usage and integer(usage['total_tokens']) != p + o:
        raise ForwardingError('usage_unknown')
    details = usage.get('prompt_tokens_details', {})
    if not isinstance(details, dict):
        raise ForwardingError('usage_unknown')
    r = integer(details.get('cached_tokens', usage.get('cached_tokens', 0)))
    w = integer(details.get('cache_write_tokens', 0))
    if 'cached_tokens' in usage and integer(usage['cached_tokens']) != r or r + w > p:
        raise ForwardingError('usage_unknown')
    output = usage.get('completion_tokens_details', {})
    if not isinstance(output, dict):
        raise ForwardingError('usage_unknown')
    reasoning = integer(output['reasoning_tokens']) if 'reasoning_tokens' in output else None
    if reasoning is not None and reasoning > o:
        raise ForwardingError('usage_unknown')
    # Cache writes and uncached input both cost 3 micro-USD/token at the 5m TTL.
    # Round up to a whole micro-dollar; never add reasoning a second time.
    amount = (30 * (p - r) + 3 * r + 150 * o + 9) // 10
    return {'input_tokens': p, 'output_tokens': o, 'cached_tokens': r, 'cache_write_tokens': w,
            'reasoning_tokens': reasoning, 'cache_breakdown_known': 'prompt_tokens_details' in usage,
            'cache_read_known': 'cached_tokens' in details or 'cached_tokens' in usage,
            'cache_write_known': 'cache_write_tokens' in details,
            'cost_micro_usd': amount, 'rate_card': 'kimi-k3-open-platform-usd-2026-10-13-5m',
            'cost_kind': 'estimated_from_provider_usage'}


class UsageLedger:
    def __init__(self, path, *, clock=time.time, reservation_rule=reservation_cost, completion_limit=COMPLETION_LIMIT):
        self.clock = clock
        self.reservation_rule, self.completion_limit = reservation_rule, completion_limit
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False, timeout=10)
        self.db.row_factory = sqlite3.Row
        self.zone = ZoneInfo('America/Sao_Paulo')
        self.db.execute('''CREATE TABLE IF NOT EXISTS kimi_reservations(
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, request_id TEXT NOT NULL, generation INTEGER NOT NULL,
            day TEXT NOT NULL, created REAL NOT NULL, dispatched REAL, status TEXT NOT NULL,
            body_bytes INTEGER NOT NULL, reserved_micro_usd INTEGER NOT NULL, cost_micro_usd INTEGER,
            usage_json TEXT, reason TEXT, UNIQUE(session_id,request_id,generation))''')
        self.db.execute('CREATE TABLE IF NOT EXISTS kimi_control(name TEXT PRIMARY KEY,value REAL NOT NULL)')

    def close(self):
        self.db.close()

    def records(self):
        with self.lock:
            return [dict(r) for r in self.db.execute('SELECT * FROM kimi_reservations ORDER BY rowid')]

    def reserve(self, session_id, request_id, generation, size):
        amount = self.reservation_rule(size)
        if type(amount) is not int or not 0 < amount <= 50000:
            raise ForwardingError('budget_exceeded')
        if not all(isinstance(v, str) and 0 < len(v) <= 128 for v in (session_id, request_id)) or type(generation) is not int or generation not in (1, 2):
            raise ForwardingError('request_not_admitted')
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                now = self.clock()
                day = datetime.fromtimestamp(now, self.zone).date().isoformat()
                rows = list(self.db.execute('SELECT * FROM kimi_reservations'))
                if any(r['status'] in ('reserved', 'dispatched', 'unresolved') for r in rows):
                    raise ForwardingError('concurrency_limited')
                cooldown = self.db.execute("SELECT value FROM kimi_control WHERE name='cooldown'").fetchone()
                if cooldown and now < cooldown[0] or sum(r['dispatched'] is not None and r['dispatched'] > now - 60 for r in rows) >= 3:
                    raise ForwardingError('rate_limited')
                def charged(r):
                    return r['cost_micro_usd'] if r['cost_micro_usd'] is not None else r['reserved_micro_usd']
                if (amount > 50000 or sum(charged(r) for r in rows if r['session_id'] == session_id) + amount > 250000
                        or sum(charged(r) for r in rows if r['day'] == day) + amount > 1000000
                        or sum(r['day'] == day and r['dispatched'] is not None for r in rows) >= 18):
                    raise ForwardingError('budget_exceeded')
                identity = uuid.uuid4().hex
                self.db.execute('INSERT INTO kimi_reservations(id,session_id,request_id,generation,day,created,status,body_bytes,reserved_micro_usd) VALUES(?,?,?,?,?,?,?,?,?)',
                                (identity, session_id, request_id, generation, day, now, 'reserved', size, amount))
                self.db.execute('COMMIT')
                return identity
            except sqlite3.IntegrityError:
                self.db.execute('ROLLBACK')
                raise ForwardingError('request_not_admitted') from None
            except BaseException:
                self.db.execute('ROLLBACK')
                raise

    def dispatch(self, identity):
        with self.lock:
            result = self.db.execute("UPDATE kimi_reservations SET status='dispatched',dispatched=? WHERE id=? AND status='reserved'", (self.clock(), identity))
            if result.rowcount != 1:
                raise ForwardingError('request_not_admitted')

    def unresolved(self, identity, reason):
        with self.lock:
            self.db.execute("UPDATE kimi_reservations SET status='unresolved',reason=? WHERE id=? AND status='dispatched'", (ForwardingError(reason).code, identity))

    def settle(self, identity, usage):
        record = cost_usage(usage)
        with self.lock:
            row = self.db.execute("SELECT * FROM kimi_reservations WHERE id=? AND status='dispatched'", (identity,)).fetchone()
            if row is None:
                raise ForwardingError('request_not_admitted')
            uncertain = (record['input_tokens'] > row['body_bytes'] + INPUT_ALLOWANCE
                         or record['output_tokens'] > self.completion_limit or record['cost_micro_usd'] > row['reserved_micro_usd'])
            self.db.execute('UPDATE kimi_reservations SET status=?,cost_micro_usd=?,usage_json=?,reason=? WHERE id=?',
                            ('unresolved' if uncertain else 'settled', record['cost_micro_usd'], json.dumps(record),
                             'usage_unknown' if uncertain else None, identity))
            if uncertain:
                raise ForwardingError('usage_unknown')
            return record

    def rate_limited(self, identity, retry_after):
        # 429 rejected the request. Keep its whole reservation as conservative cost,
        # but distinguish a known rejection from an ambiguous network timeout.
        seconds = retry_after if type(retry_after) in (int, float) and math.isfinite(retry_after) and retry_after >= 0 else 60
        seconds = min(seconds, 86400)
        with self.lock:
            self.db.execute("UPDATE kimi_reservations SET status='rejected',reason='rate_limited' WHERE id=? AND status='dispatched'", (identity,))
            self.db.execute("INSERT INTO kimi_control VALUES('cooldown',?) ON CONFLICT(name) DO UPDATE SET value=max(value,excluded.value)", (self.clock() + seconds,))
