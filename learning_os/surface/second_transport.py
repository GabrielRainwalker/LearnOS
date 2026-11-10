"""Second grant reuses the certified Hermes loop, gate and credential forwarder."""
import json
from pathlib import Path

from learning_os.surface.smoke_transport import SmokeRuntime, _SmokePermit, _OfflineSmokePermit
from learning_os.surface.second_authorization import (
    SecondAuthorization, SecondUsageLedger, HISTORICAL_SHA, legacy_snapshot)
from learning_os.surface.smoke_authorization import billing_preflight
from learning_os.surface.projection import PROJECT
from learning_os.surface.usage import ForwardingError


class _SecondPermit:
    def __init__(self, fingerprints):
        self.fingerprints = fingerprints


class _OfflineSecondPermit:
    def __init__(self, fingerprints):
        self.fingerprints = fingerprints


class SecondSmokeRuntime(SmokeRuntime):
    def __init__(self, source, python, dependencies, journal, legacy, historical_sha, permit,
                 *, verify=None, verify_dispatch=None, mock=None, clock=None, timeout_caps=None):
        production = type(permit) is _SecondPermit
        if type(permit) not in (_SecondPermit, _OfflineSecondPermit):
            raise ForwardingError('authorization_missing')
        if Path(journal).resolve() == Path(legacy).resolve():
            raise ForwardingError('request_not_admitted')
        state = PROJECT / '.learning-os-gate-b'
        if production and (Path(journal) != state / 'second.sqlite3' or Path(legacy) != state / 'surface.sqlite3'
                           or historical_sha != HISTORICAL_SHA or not callable(verify)):
            raise ForwardingError('request_not_admitted')
        if production and (mock is not None or clock is not None or timeout_caps is not None):
            raise ForwardingError('request_not_admitted')
        if production and not callable(verify_dispatch):
            raise ForwardingError('authorization_missing')
        legacy_snapshot(legacy, historical_sha)
        old_permit = _SmokePermit(permit.fingerprints) if production else _OfflineSmokePermit()
        super().__init__(source, python, dependencies, journal, old_permit,
                         mock=mock, clock=clock, timeout_caps=timeout_caps)
        self.ledger.close()
        self.second_permit = permit
        self.legacy, self.historical_sha, self.grant = Path(legacy).absolute(), historical_sha, None
        self.verify = verify or (lambda: None)
        self.verify_dispatch = verify_dispatch or self.verify
        self.ledger = SecondUsageLedger(self.journal, self.legacy, historical_sha, permit.fingerprints, **self.clock_options)

    def authorization(self):
        return SecondAuthorization(self.journal, self.legacy, self.historical_sha,
                                   self.second_permit.fingerprints, self.grant)

    def arm(self, plan, confirmation, session_id, request_id):
        self.verify()
        billing_preflight(len(json.dumps(plan, ensure_ascii=False).encode()), acknowledged=True, **self.clock_options)
        auth = self.authorization()
        try:
            self.grant = auth.authorize(plan, confirmation, session_id, request_id)
            self.ledger.grant = self.grant
            self.armed = True
        finally:
            auth.close()

    def forward(self, *args, **kwargs):
        self.verify_dispatch()
        return super().forward(*args, **kwargs)

    def forwarding_options(self):
        return {'authorization_ordinal': 2, 'grant_id': self.grant,
                'historical_journal': str(self.legacy), 'historical_sha': self.historical_sha,
                'certified_fingerprints': self.second_permit.fingerprints}
