"""Fixed final smoke scope over the existing certified runtime/forwarder."""
from pathlib import Path

from learning_os.surface.smoke_transport import SmokeRuntime, _SmokePermit, _OfflineSmokePermit
from learning_os.surface.second_transport import SecondSmokeRuntime
from learning_os.surface.third_authorization import (
    ThirdAuthorization, ThirdUsageLedger, history_snapshot, history_digest, HISTORICAL_SHA, SECOND_SHA)
from learning_os.surface.projection import PROJECT
from learning_os.surface.usage import ForwardingError


class _ThirdPermit:
    def __init__(self, fingerprints):
        self.fingerprints = fingerprints


class _OfflineThirdPermit:
    def __init__(self, fingerprints):
        self.fingerprints = fingerprints


class ThirdSmokeRuntime(SecondSmokeRuntime):
    def __init__(self, source, python, dependencies, journal, legacy, permit, *, verify=None,
                 verify_dispatch=None, mock=None, clock=None, timeout_caps=None,
                 first_sha=HISTORICAL_SHA, second_sha=SECOND_SHA):
        production = type(permit) is _ThirdPermit
        if type(permit) not in (_ThirdPermit, _OfflineThirdPermit):
            raise ForwardingError('authorization_missing')
        first, journal = Path(legacy).absolute(), Path(journal).absolute()
        if journal.resolve() in {first.resolve(), (first.parent / 'second.sqlite3').resolve()}:
            raise ForwardingError('request_not_admitted')
        state = PROJECT / '.learning-os-gate-b'
        if production and (journal != state / 'third.sqlite3' or first != state / 'surface.sqlite3'
                or first_sha != HISTORICAL_SHA or second_sha != SECOND_SHA
                or not callable(verify) or not callable(verify_dispatch)
                or mock is not None or clock is not None or timeout_caps is not None):
            raise ForwardingError('request_not_admitted')
        history_snapshot(first, first_sha, second_sha)
        # The inherited worker, gate, HTTP client and one-generation latches are
        # unchanged. Only the fixed grant/ledger factories differ.
        SmokeRuntime.__init__(self, source, python, dependencies, journal,
                              _SmokePermit(permit.fingerprints) if production else _OfflineSmokePermit(),
                              mock=mock, clock=clock, timeout_caps=timeout_caps)
        self.ledger.close()
        self.second_permit = permit  # shared arm() binds the complete fingerprint
        self.first_sha, self.second_sha = first_sha, second_sha
        self.legacy, self.historical_sha, self.grant = first, history_digest(first_sha, second_sha), None
        self.verify, self.verify_dispatch = verify or (lambda: None), verify_dispatch or verify or (lambda: None)
        self.ledger = ThirdUsageLedger(journal, first, self.historical_sha, permit.fingerprints,
                                      first_sha=first_sha, second_sha=second_sha, **self.clock_options)

    def authorization(self):
        return ThirdAuthorization(self.journal, self.legacy, self.historical_sha,
                                  self.second_permit.fingerprints, self.grant,
                                  first_sha=self.first_sha, second_sha=self.second_sha)

    def forwarding_options(self):
        return {'authorization_ordinal': 3, 'grant_id': self.grant,
                'historical_journal': str(self.legacy), 'historical_sha': self.historical_sha,
                'first_sha': self.first_sha, 'second_sha': self.second_sha,
                'certified_fingerprints': self.second_permit.fingerprints}
