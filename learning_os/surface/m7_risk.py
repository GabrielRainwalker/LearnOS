"""Owner-approved risk policy; prospective decisions, no real grants or transport.

Trusted supervisor operations only. Nothing here is registered as a Hermes tool
or browser route. Audit records reuse the anchored append-only m7_audit table.
General policy acceptance is never an individual approval or historical waiver.
"""
import hashlib
import json

from learning_os.surface.m7_pricing import FinanceError, PricingPolicy, digest
from learning_os.surface.projection import PROJECT

POLICY_PATH = PROJECT / 'docs/setup/learning-os-financial-risk-v1.json'
RISKS = [
    'local_budgets_are_preventive_not_invoice_caps',
    'project_budgets_and_prepaid_balance_may_allow_debt_or_delayed_charges',
    'actual_liability_may_exceed_local_request_estimate',
    'taxes_rounding_cache_delayed_accounting_and_uncertain_dispatch',
    'every_real_call_requires_separate_explicit_human_approval',
    'risk_acceptance_does_not_authorize_a_call',
]
LIMITS = dict(request_micro_usd=50000, session_micro_usd=250000, day_micro_usd=1000000,
    requests_per_day=18, concurrency=1, rpm=3, automatic_retries=0, fallback=False,
    body_bytes=2560, completion_tokens=1024, reasoning_effort='low', stream=False, one_use_ticket=True)
PREFIX = 'financial_risk_approval_v1:'
EXCEPTION_FIELDS = {'version','kind','history_sha256','proposal_sha256','risk_policy_sha256',
    'expires_at','reviewer','historical_records_unchanged','unresolved_override'}


def approved_policy():
    try:
        p = json.loads(POLICY_PATH.read_text(encoding='utf-8'))
        expected = dict(version='financial-risk-acceptance-v1', decision='accept_residual_billing_risk',
            accepted_by='project_owner_explicit_user_instruction',
            authorization_basis='Milestone 7 Explicit Financial Risk Policy Revision', recorded_on='2026-10-23',
            requires_external_invoice_cap=False, authorizes_call=False, prospective_exception=None,
            historical_fourth_smoke_forbidden=True, risks=RISKS, limits=LIMITS)
        # JSON encoding preserves strict boolean/int distinctions, unlike ==.
        if json.dumps(p,sort_keys=True) != json.dumps(expected,sort_keys=True): raise ValueError()
        return {'policy':p, 'sha256':digest(p)}
    except (OSError, ValueError, TypeError): raise FinanceError('risk_acceptance_required') from None


def real_preflight(evidence=None):
    """Replaces invoice proof as the active gate. Deliberately no real authority.

    Even a complete-looking dictionary cannot mint a grant. A later, separately
    approved implementation must load persistent decisions, not trust this DTO.
    """
    approved_policy()
    if not isinstance(evidence,dict) or evidence.get('individual_approval') is not True:
        raise FinanceError('individual_approval_required')
    raise FinanceError('real_authorization_unavailable')


def _synthetic(store):
    from learning_os.surface.m7_accounting import Milestone7Accounting, test_root
    if type(store) is not Milestone7Accounting or not store.offline: raise FinanceError('synthetic_only')
    test_root(store.root)
    store._integrity()


def decision(store, ticket, risk, exception, pricing, wire):
    _synthetic(store)
    expected = approved_policy()
    try:
        if type(risk) is not dict or digest(risk) != digest(expected): raise ValueError()
    except (ValueError,TypeError): raise FinanceError('risk_acceptance_required') from None
    if type(pricing) is not PricingPolicy: raise FinanceError('pricing_incomplete')
    now = store.clock(); pricing.validate(now)
    row = store.status(ticket); b = json.loads(row['binding'])
    if now >= row['expires']: raise FinanceError('ticket_spent_expired_or_mismatched')
    if (type(wire) is not bytes or hashlib.sha256(wire).hexdigest()!=b['wire_sha256']
            or len(wire)!=b['wire_bytes']): raise FinanceError('request_binding_changed')
    if pricing.identity!=b['pricing_snapshot']: raise FinanceError('pricing_snapshot_mismatch')
    if pricing.estimate(len(wire),now)!=b['reserved_micro_usd']: raise FinanceError('budget_exceeded')
    if (type(exception) is not dict or set(exception)!=EXCEPTION_FIELDS
            or not isinstance(exception['version'],str) or not 0<len(exception['version'])<=128
            or exception['kind']!='one_prospective_diagnostic_not_legacy_fourth_smoke'
            or exception['history_sha256']!=store.history.identity
            or exception['proposal_sha256']!=row['binding_hash']
            or exception['risk_policy_sha256']!=risk['sha256']
            or type(exception['expires_at']) is not int or not now<exception['expires_at']<=row['expires']
            or not isinstance(exception['reviewer'],str) or not 0<len(exception['reviewer'].strip())<=128
            or exception['historical_records_unchanged'] is not True
            or exception['unresolved_override'] is not False): raise FinanceError('prospective_exception_required')
    if any(r['status'] in ('unresolved','reserved','dispatched') for r in store.history.rows):
        raise FinanceError('historical_unresolved')
    # No raw model data, request contents or secrets in the audit record.
    return {'binding_sha256':row['binding_hash'], 'ticket':ticket, 'risk_acceptance':expected,
        'prospective_exception':exception, 'pricing_snapshot':pricing.identity,
        'estimated_micro_usd':b['reserved_micro_usd'], 'history_sha256':store.history.identity,
        'purpose':'one_synthetic_diagnostic_only', 'real_authorization':False}


def confirmation(value): return 'APPROVE ONE SYNTHETIC DIAGNOSTIC '+digest(value)


def approve_offline(store,ticket,risk,exception,pricing,wire,human_confirmation):
    _synthetic(store)
    with store.lock:
        value = decision(store,ticket,risk,exception,pricing,wire)
        if human_confirmation!=confirmation(value): raise FinanceError('individual_approval_required')
        store.db.execute('BEGIN IMMEDIATE')
        try:
            if store.status(ticket)['status']!='proposed': raise FinanceError('ticket_spent_expired_or_mismatched')
            store._audit(ticket,PREFIX+json.dumps(value,sort_keys=True))
            store.db.execute("UPDATE m7_proposals SET status='approved_offline' WHERE ticket=?",(ticket,))
            store._audit(ticket,'approved_offline'); store.db.execute('COMMIT'); store._checkpoint()
        except BaseException: store._rollback(); raise
        return value


def _approved(store,ticket,pricing,wire):
    _synthetic(store)
    records = [r[0] for r in store.db.execute('SELECT phase FROM m7_audit WHERE ticket=? ORDER BY sequence',(ticket,))
        if r[0].startswith(PREFIX)]
    if len(records)!=1: raise FinanceError('individual_approval_required')
    try:
        value=json.loads(records[0][len(PREFIX):])
        current=decision(store,ticket,value['risk_acceptance'],value['prospective_exception'],pricing,wire)
    except (KeyError,ValueError,TypeError) as error:
        if isinstance(error,FinanceError): raise
        raise FinanceError('individual_approval_required') from None
    if value!=current: raise FinanceError('individual_approval_required')
    return store.status(ticket)


def reserve_offline(store,ticket,pricing,wire):
    # Reuse all existing atomic budgets, rate/concurrency checks and crash rules.
    with store.lock:
        row=_approved(store,ticket,pricing,wire)
        return store._reserve_offline(ticket,row['binding_hash'],pricing)


def consume_offline(store,ticket,pricing,wire):
    with store.lock:
        row=_approved(store,ticket,pricing,wire)
        return store._consume_offline(ticket,row['binding_hash'])
