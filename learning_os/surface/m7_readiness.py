"""Read-only financial readiness diagnostics. No journal initialization or keys."""
import hashlib
import json
import time
from learning_os.surface.projection import PROJECT
from learning_os.surface.m7_pricing import PricingPolicy,FinanceError
from learning_os.surface.m7_risk import approved_policy,POLICY_PATH

POLICY=PROJECT/'docs/setup/learning-os-7b-price-policy.json'
SOURCES=PROJECT/'docs/setup/learning-os-7b-source-snapshots'


def observed_policy():
    data=json.loads(POLICY.read_text())
    actual={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(SOURCES.glob('*.json'))}
    if actual!=data['source_snapshots']:raise FinanceError('pricing_source_changed')
    prices=json.loads((SOURCES/'pricing.json').read_text())
    for field,source in (('input_usd_per_million','input_per_million'),('output_usd_per_million','output_per_million'),
            ('cache_read_usd_per_million','cache_read_per_million'),('cache_write_usd_per_million','cache_write_per_million')):
        if data[field]!=prices[source]:raise FinanceError('pricing_source_changed')
    return PricingPolicy(data)


def financial_configuration():
    files=[POLICY,POLICY_PATH,*SOURCES.glob('*.json'),PROJECT/'.gitattributes',PROJECT/'.gitignore']
    return {p.relative_to(PROJECT).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(files)}


def readiness(*,clock=time.time):
    from learning_os.surface.m7_accounting import historical_set,DURABLE_ROOT
    policy=observed_policy();data=policy.data;history=historical_set()
    risk=approved_policy()
    blockers=['phase7b_real_authorization_unavailable','individual_approval_required','prospective_exception_required']
    try:policy.validate(clock())
    except FinanceError as error:blockers.append(str(error))
    if data['review'] is None:blockers.append('pricing_review_required')
    if any(r['status']=='unresolved' for r in history.rows):blockers.append('historical_unresolved')
    return {'phase':'7B-risk-revision','risk_policy_sha256':risk['sha256'],'risk_acceptance_recorded':True,
        'external_invoice_cap_required':False,'local_limits_are_invoice_caps':False,
        'prospective_exception_recorded':False,'pricing_snapshot':policy.identity,'pricing_sources_match':True,
        'policy_expires_at':data['expires_at'],'unknown_fields':[k for k,v in data.items() if v is None],
        'human_price_review_recorded':data['review'] is not None,'invoice_cap_proven':False,
        'historical_authorizations_consumed':3,'historical_unresolved_reservations':sum(r['status']=='unresolved' for r in history.rows),
        'historical_carried_micro_usd':sum(max(r['reserved_micro_usd'],r['cost_micro_usd'] or 0) if r['status']=='unresolved'
            else r['cost_micro_usd'] if r['cost_micro_usd'] is not None else r['reserved_micro_usd'] for r in history.rows),
        'durable_accounting_initialized':DURABLE_ROOT.exists(),'new_real_grants':0,
        'credential_access':False,'real_kimi_calls':0,'live_activation_permitted':False,
        'real_authorization_available':False,'blockers':blockers}


def main():
    # Intentionally no --authorize, --dispatch, --credential or journal override.
    import argparse
    argparse.ArgumentParser(description='Read-only Phase 7B readiness; no activation.').parse_args()
    print(json.dumps(readiness(),indent=2));return 0


if __name__=='__main__':raise SystemExit(main())
