"""Persistent, irreversible one-shot authority; no credential or learner data."""
import hashlib
import json
import sqlite3
import time
from datetime import date, datetime
from zoneinfo import ZoneInfo

from learning_os.surface.usage import ForwardingError

ENDPOINT = 'https://api.moonshot.ai/v1/chat/completions'
BODY_LIMIT = 2560
OUTPUT_LIMIT = 1024
CONFIRMATION = 'AUTHORIZE ONE KIMI REQUEST; APPLICATION BOUND ONLY; NO INVOICE GUARANTEE'
PRICE_REVIEW = date(2026, 10, 13)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False).encode()).hexdigest()


def billing_preflight(size, *, acknowledged=False, clock=time.time):
    if acknowledged is not True:
        raise ForwardingError('billing_not_authorized')
    today = datetime.fromtimestamp(clock(), ZoneInfo('America/Sao_Paulo')).date()
    if not 0 <= (today - PRICE_REVIEW).days <= 7:
        raise ForwardingError('pricing_review_expired')
    if type(size) is not int or not 0 < size <= BODY_LIMIT:
        raise ForwardingError('request_too_large')
    # NOT an exact tokenizer count or hard invoice cap. Deliberately assumes
    # full-price input PLUS worst 1h cache-write price, with no cache discount.
    amount = 9 * (size + 1024) + 15 * OUTPUT_LIMIT
    if amount > 50000:
        raise ForwardingError('budget_exceeded')
    return amount


class SmokeAuthorization:
    def __init__(self, journal):
        self.path = str(journal)
        self.db = sqlite3.connect(journal, isolation_level=None, timeout=10)
        self.db.execute('''CREATE TABLE IF NOT EXISTS smoke_authority(
            id INTEGER PRIMARY KEY CHECK(id=1), status TEXT NOT NULL,
            plan_hash TEXT NOT NULL, fingerprint TEXT NOT NULL,
            wire_hash TEXT, reservation TEXT, endpoint TEXT NOT NULL,
            acknowledged INTEGER NOT NULL CHECK(acknowledged=1))''')

    def close(self):
        self.db.close()

    def authorize(self, plan, fingerprint, confirmation):
        if confirmation != CONFIRMATION or not isinstance(fingerprint, str) or len(fingerprint) != 64:
            raise ForwardingError('authorization_missing')
        try:
            self.db.execute("INSERT INTO smoke_authority(id,status,plan_hash,fingerprint,endpoint,acknowledged) VALUES(1,'authorized',?,?,?,1)",
                            (digest(plan), fingerprint, ENDPOINT))
        except sqlite3.IntegrityError:
            raise ForwardingError('authorization_spent') from None

    def commit(self, plan, wire, reservation):
        changed = self.db.execute("UPDATE smoke_authority SET status='committed',wire_hash=?,reservation=? WHERE id=1 AND status='authorized' AND plan_hash=? AND endpoint=? AND acknowledged=1",
                                  (hashlib.sha256(wire).hexdigest(), reservation, digest(plan), ENDPOINT))
        if changed.rowcount != 1:
            raise ForwardingError('authorization_spent')

    def consume(self, plan, wire, reservation):
        # Commit BEFORE credentials, TLS or HTTP. A crash consumes authority even
        # when no request left the host. Never reset/retry uncertain work.
        changed = self.db.execute("UPDATE smoke_authority SET status='consumed' WHERE id=1 AND status='committed' AND plan_hash=? AND wire_hash=? AND reservation=? AND endpoint=? AND acknowledged=1",
                                  (digest(plan), hashlib.sha256(wire).hexdigest(), reservation, ENDPOINT))
        if changed.rowcount != 1:
            raise ForwardingError('authorization_spent')

