"""Trusted local per-operation approval. No browser or model approval endpoint.

The legacy fourth-smoke authority stays forbidden. A separately reviewed,
prospective exception carries ALL historical liability without reconciling it.
This module contains no network or credential loader.
"""
import hashlib
import json
from learning_os.harness.diagnostic_scope import DiagnosticScope,H1
from learning_os.surface.m7_pricing import FinanceError,PricingPolicy,digest
from learning_os.surface.m7_risk import approved_policy

EXCEPTION='prospective_fourth_diagnostic_v1:'
APPROVAL='controlled_call_approval_v1:'
CLAIM='controlled_forwarder_claim_v1'


def exception_confirmation(value):return 'APPROVE PROSPECTIVE EXCEPTION '+digest(value)
def call_confirmation(value):return 'AUTHORIZE EXACTLY ONE REQUEST '+digest(value)


def _records(store,ticket,prefix):
    return [json.loads(r[0][len(prefix):]) for r in store.db.execute(
        'SELECT phase FROM m7_audit WHERE ticket=? ORDER BY sequence',(ticket,)) if r[0].startswith(prefix)]


def _append(store,ticket,prefix,value):
    with store.lock:
        store._integrity();store.db.execute('BEGIN IMMEDIATE')
        try:
            if _records(store,ticket,prefix):raise FinanceError('ticket_spent_expired_or_mismatched')
            store._audit(ticket,prefix+json.dumps(value,sort_keys=True))
            store.db.execute('COMMIT');store._checkpoint()
        except BaseException:store._rollback();raise


def charged(row):
    return (max(row['reserved_micro_usd'],row['cost_micro_usd'] or 0)
            if row['status'] in ('reserved','dispatched','unresolved') else
            row['cost_micro_usd'] if row['cost_micro_usd'] is not None else row['reserved_micro_usd'])


class _Admission:
    def __init__(self,call):self.call=call


def check_admission(store,ticket,admission):
    if type(admission) is not _Admission or admission.call.store is not store or admission.call.ticket!=ticket:
        raise FinanceError('individual_approval_required')
    admission.call._approved()


class ControlledCall:
    def __init__(self,store,ticket,harness,scope,request,wire,pricing,fingerprints):
        if type(scope) is not DiagnosticScope or type(pricing) is not PricingPolicy or not callable(fingerprints):
            raise FinanceError('proposal_binding_invalid')
        self.store,self.ticket,self.harness,self.scope=store,ticket,harness,scope
        self.request,self.wire,self.pricing,self.fingerprints=request,wire,pricing,fingerprints
        self._real_permit=None

    def _current(self):
        from learning_os.surface.m7_authorization import build_proposal_binding
        self.store._integrity();row=self.store.status(self.ticket);bound=json.loads(row['binding'])
        if self.store.clock()>=row['expires']:raise FinanceError('ticket_spent_expired_or_mismatched')
        expected=build_proposal_binding(self.harness,self.scope.session_id,self.scope.operation_id,
            self.request,self.wire,H1,self.pricing,self.fingerprints(),self.store.clock(),scope=self.scope)
        # Expiration was fixed at proposal creation, never extended on polling.
        expected['expires_at']=bound['expires_at']
        if digest(expected)!=row['binding_hash']:raise FinanceError('request_binding_changed')
        if not self.store.offline and self._real_permit is None:raise FinanceError('real_authorization_unavailable')
        return row,bound

    def exception_proposal(self,reviewer):
        row,b=self._current()
        if not isinstance(reviewer,str) or not 0<len(reviewer.strip())<=128:raise FinanceError('prospective_exception_required')
        return dict(version=1,kind='one_prospective_fourth_diagnostic',proposal_sha256=row['binding_hash'],
            exercise_id=b['exercise_id'],instruction_id=H1,model=b['model'],endpoint=b['endpoint'],
            request_sha256=b['wire_sha256'],estimated_micro_usd=b['reserved_micro_usd'],
            history_sha256=self.store.history.identity,risk_policy_sha256=approved_policy()['sha256'],
            expires_at=b['expires_at'],reviewer=reviewer,acknowledges_historical_prohibition=True,
            historical_records_unchanged=True,carry_all_historical_exposure=True,
            reconciles_historical_hold=False,authorizes_call=False)

    def approve_exception(self,proposal,confirmation):
        if type(proposal) is not dict:raise FinanceError('prospective_exception_required')
        expected=self.exception_proposal(proposal.get('reviewer'))
        if digest(proposal)!=digest(expected) or confirmation!=exception_confirmation(expected):
            raise FinanceError('prospective_exception_required')
        if self.store.status(self.ticket)['status']!='proposed':raise FinanceError('ticket_spent_expired_or_mismatched')
        _append(self.store,self.ticket,EXCEPTION,expected)

    def _exception(self):
        records=_records(self.store,self.ticket,EXCEPTION)
        if len(records)!=1:raise FinanceError('prospective_exception_required')
        if digest(records[0])!=digest(self.exception_proposal(records[0].get('reviewer'))):
            raise FinanceError('prospective_exception_required')
        return records[0]

    def review(self):
        row,b=self._current();exception=self._exception()
        history=sum(map(charged,self.store.history.rows));records=self.store.records()
        session_used=history+sum(charged(r) for r in records if r['session_id']==b['session_id'])
        # Reporting all new rows conservatively is stronger than calendar-window
        # filtering; actual admission still uses the existing atomic day policy.
        day_used=history+sum(map(charged,records))
        return dict(version=1,ticket=self.ticket,binding_sha256=row['binding_hash'],
            exercise_id=b['exercise_id'],instruction_id=H1,model=b['model'],endpoint=b['endpoint'],
            source_version=b['source_version'],domain_id=b['domain_id'],domain_version=1,
            request_sha256=b['wire_sha256'],request_bytes=b['wire_bytes'],fingerprints=b['fingerprints'],
            expires_at=b['expires_at'],pricing_snapshot=self.pricing.identity,
            pricing_review_status='approved',prospective_exception_status='approved_for_this_proposal_only',
            pricing_expires_at=self.pricing.data['expires_at'],estimated_micro_usd=b['reserved_micro_usd'],
            historical_carried_micro_usd=history,historical_unresolved_micro_usd=sum(charged(r) for r in self.store.history.rows if r['status']=='unresolved'),
            remaining_session_micro_usd=250000-session_used,remaining_day_micro_usd=1000000-day_used,
            exception_sha256=digest(exception),risk=approved_policy(),estimated_limits_are_invoice_caps=False,
            purpose='synthetic_https_only' if self.store.offline else 'one_explicitly_authorized_real_diagnostic')

    def approve(self,confirmation):
        with self.store.lock:
            value=self.review()
            if confirmation!=call_confirmation(value):raise FinanceError('individual_approval_required')
            row=self.store.status(self.ticket)
            if row['status']!='proposed':raise FinanceError('ticket_spent_expired_or_mismatched')
            _append(self.store,self.ticket,APPROVAL,value)
            # Separate durable decisions: a crash after approval audit but before
            # transition fails closed; it never synthesizes a new approval.
            self.store._transition(self.ticket,row['binding_hash'],'proposed','approved_offline')

    def _approved(self):
        self._exception();records=_records(self.store,self.ticket,APPROVAL)
        if len(records)!=1:raise FinanceError('individual_approval_required')
        old=records[0];current=self.review()
        # Reservations affect budget display but never the approved request.
        for key in ('remaining_session_micro_usd','remaining_day_micro_usd'):current[key]=old[key]
        if digest(old)!=digest(current):raise FinanceError('individual_approval_required')
        return self.store.status(self.ticket)

    def reserve(self):
        with self.store.lock:
            row=self._approved()
            return self.store._reserve_offline(self.ticket,row['binding_hash'],self.pricing,_control=_Admission(self))

    def consume(self):
        with self.store.lock:
            row=self._approved()
            return self.store._consume_offline(self.ticket,row['binding_hash'],_control=_Admission(self))

    def enable_real(self,permit):
        from learning_os.surface.controlled_runtime import _LivePermit
        if self.store.offline or type(permit) is not _LivePermit:raise FinanceError('real_authorization_unavailable')
        permit.verify();self._real_permit=permit


def claim_forwarder(payload,*,mock):
    """Credential-owning child claims an already consumed ticket exactly once.

    Parent consumption makes process-start crashes uncertain. This additional
    durable claim forbids replay of the child command after uncertain delivery.
    Startup recovery is intentionally not invoked inside this owned continuation.
    """
    import time
    from pathlib import Path
    from learning_os.surface.m7_accounting import Milestone7Accounting,HistorySet,historical_set,test_root,DURABLE_ROOT
    root=Path(payload['journal']).absolute().parent
    if mock:
        test_root(root);history=HistorySet(payload['m7_history_root'],payload['m7_history_review'])
        if any(not p.is_relative_to(Path(__import__('tempfile').gettempdir()).resolve()) for p in history.paths):
            raise FinanceError('synthetic_only')
        clock=lambda:payload['offline_price_time']
    else:
        if root!=DURABLE_ROOT or 'm7_history_root' in payload:raise FinanceError('real_authorization_unavailable')
        history=historical_set();clock=time.time
    store=Milestone7Accounting._open(root,history,clock,mock,recover=False)
    try:
        row=store.status(payload['m7_ticket']);b=json.loads(row['binding'])
        wire=payload['wire'].encode('utf-8');now=clock()
        approvals=_records(store,row['ticket'],APPROVAL);exceptions=_records(store,row['ticket'],EXCEPTION)
        if (row['status']!='consumed_offline' or row['reservation']!=payload['reservation'] or now>=row['expires']
                or len(approvals)!=1 or len(exceptions)!=1):raise FinanceError('individual_approval_required')
        approval,exception=approvals[0],exceptions[0]
        policy=PricingPolicy(json.loads(store.db.execute('SELECT body FROM m7_prices WHERE id=?',(b['pricing_snapshot'],)).fetchone()[0]))
        policy.validate(now)
        from learning_os.surface.instruction_selection import validate_mapping
        if (b['wire_sha256']!=hashlib.sha256(wire).hexdigest() or b['wire_bytes']!=len(wire)
                or b['fingerprints']!=payload['m7_fingerprints'] or b['instruction_id']!=H1
                or set(validate_mapping(payload['expected']))!={H1}
                or approval['binding_sha256']!=row['binding_hash'] or approval['exception_sha256']!=digest(exception)
                or approval['risk']!=approved_policy() or exception['history_sha256']!=history.identity
                or exception['proposal_sha256']!=row['binding_hash'] or exception['expires_at']<=now
                or b['reserved_micro_usd']!=policy.estimate(len(wire),now)):
            raise FinanceError('request_binding_changed')
        store.db.execute('BEGIN IMMEDIATE')
        try:
            if store.db.execute('SELECT 1 FROM m7_audit WHERE ticket=? AND phase=?',(row['ticket'],CLAIM)).fetchone():
                raise FinanceError('ticket_spent_expired_or_mismatched')
            store._audit(row['ticket'],CLAIM);store.db.execute('COMMIT');store._checkpoint()
        except BaseException:store._rollback();raise
    finally:store.close()
