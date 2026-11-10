"""Trusted per-call proposal construction; intentionally no real approval path."""
import hashlib
import json
from learning_os.surface.m7_pricing import FinanceError,PricingPolicy,ENDPOINT,BODY_LIMIT,OUTPUT_LIMIT
from learning_os.surface.projection import PROJECT,PIN

def financial_evidence():
    from learning_os.surface.m7_risk import approved_policy
    # A policy decision, never an invoice guarantee or individual call approval.
    return approved_policy()['sha256']


def build_proposal_binding(harness,session_id,request_id,request,wire,instruction_id,policy,fingerprints,now,*,scope=None):
    from learning_os.harness.policy import Harness
    from learning_os.harness.contracts import strict_json
    from learning_os.harness.domain_binding import assert_current_request
    from learning_os.harness.exercise_catalog import binding
    from learning_os.surface.instruction_selection import validate_mapping
    if type(harness) is not Harness or type(policy) is not PricingPolicy or type(wire) is not bytes or not 0<len(wire)<=BODY_LIMIT:
        raise FinanceError('proposal_request_invalid')
    try:
        policy.validate(now)
        if strict_json(wire.decode('utf-8'))!=request:raise ValueError()
        if (set(request)!={'model','messages','tools','tool_choice','max_completion_tokens','reasoning_effort','stream'}
                or request['model']!='kimi-k3' or request['reasoning_effort']!='low'
                or request['stream'] is not False or request['tool_choice']!='required'
                or type(request['max_completion_tokens']) is not int or request['max_completion_tokens']!=OUTPUT_LIMIT
                or len(request['tools'])!=1 or request['tools'][0]['function']['name']!='learning_os_tutor_turn'):
            raise ValueError()
        if (not isinstance(fingerprints,dict) or fingerprints.get('hermes_commit')!=PIN
                or not {'application','hermes_code','dependencies','runtime_configuration'}<=fingerprints.keys()
                or any(not isinstance(v,str) or len(v) not in (40,64) or any(c not in '0123456789abcdef' for c in v)
                    for v in fingerprints.values())):raise ValueError()
        with harness._store.lock:
            if scope is not None:scope.check(harness,session_id,request_id,request)
            else:assert_current_request(harness,session_id,request)
            if instruction_id not in validate_mapping(request):raise ValueError()
            entry=binding(harness._store,session_id)
            public=json.loads(request['messages'][1]['content'])
        return {'session_id':session_id,'exercise_id':entry['logical_id']+'@'+entry['catalog_id'],
            'source_version':str(entry['source_version'])+':'+entry['source_hash']+':'+entry['package_hash'],
            'domain_id':entry['domain_id'],'domain_version':entry['domain_version'],
            'request_state':public['request_state'],'request_id':request_id,
            'wire_sha256':hashlib.sha256(wire).hexdigest(),'wire_bytes':len(wire),
            'instruction_id':instruction_id,'model':'kimi-k3','endpoint':ENDPOINT,
            'pricing_snapshot':policy.identity,'fingerprints':dict(fingerprints),
            'financial_evidence_sha256':financial_evidence(),'reserved_micro_usd':policy.estimate(len(wire),now),
            'expires_at':min(int(now)+300,policy.data['expires_at']),
            'cache_ttl':'5m'}
    except FinanceError:raise
    except (ValueError,KeyError,TypeError,UnicodeError):raise FinanceError('proposal_request_invalid') from None


def prepare_proposal(store,harness,session_id,request_id,request,wire,instruction_id,policy,fingerprints):
    value=build_proposal_binding(harness,session_id,request_id,request,wire,instruction_id,policy,fingerprints,store.clock())
    # This creates a PROPOSAL only. It is neither a funded reservation nor a grant.
    return store.propose(value,policy)
