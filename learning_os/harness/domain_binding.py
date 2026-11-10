"""Read-only resolution of the two trusted packages; never a policy writer.

The v1 package definitions stay byte-identical to 6A. Legacy host entry points
retain their source-free Ponder identity aliases; v4 requires exact catalog pins.
"""
import hashlib
import json
from dataclasses import asdict

from learning_os.domains.registry import get_pack
from learning_os.harness.contracts import ContractError
from learning_os.harness.evidence import encoded


def resolve_pack(harness, session_id):
    store = harness._store
    with store.lock:
        version = store.db.execute('SELECT version FROM metadata').fetchone()[0]
        if version in (4,5):
            from learning_os.harness.exercise_catalog import binding,pack_for_entry
            value = binding(store, session_id)
            pack = (pack_for_entry(value) if value['source_kind']=='reviewed_exercise'
                    else get_pack(value['domain_id'],value['domain_version']))
            if pack.contract_hash != value['domain_hash']:
                raise ContractError('domain_binding_mismatch')
            if version==5:
                source=harness.active_review_source(session_id)
                if source is not None:
                    active=binding(store,source)
                    pack=pack_for_entry(active)
                    if (active['domain_id'],active['domain_version'])!=(value['domain_id'],value['domain_version']):
                        raise ContractError('review_cross_domain_refused')
            return pack
        # Compatibility only: imported_package still verifies review/revocation.
        imported = harness.imported_package(session_id)
        pack = get_pack('integer_addition_v1' if imported else 'crystallography_v1', 1)
        target = harness.state(session_id)['target']
        expected = json.loads(encoded(asdict(pack.target())))
        if not imported:
            expected['target_id'] = target['target_id']  # legacy trusted fixture alias
        if target != expected:
            raise ContractError('domain_target_mismatch')
        return pack


def request_binding(harness, session_id):
    """Opaque active-frame identity; no verifier numbers, slots or source text."""
    store = harness._store
    if store.db.execute('SELECT version FROM metadata').fetchone()[0] not in (4,5):
        return {}
    from learning_os.harness.exercise_catalog import binding
    value = binding(store, session_id)
    state = harness.state(session_id)
    details = harness._details(store.db, session_id)
    if (state['source_visibility'] != 'hidden' or not details['closed_boundary']
            or not details['source_revoked']):
        raise ContractError('source_closure_not_verified')
    counts = {table:store.db.execute('SELECT count(*) FROM '+table+' WHERE session_id=?',
                                    (session_id,)).fetchone()[0]
              for table in ('submissions','accepted_turns')}
    frame = {'session':session_id,'binding':value['catalog_id'],
             'attempt':state['current_attempt'],'phase':state['phase'],
             'hint':state['hint_level'],'stopped':state['stopped'],
             'closed':details['close_token'],'events':counts}
    if store.db.execute('SELECT version FROM metadata').fetchone()[0]==5:
        active=harness.active_review_source(session_id)
        if active:frame['active_task_binding']=binding(store,active)['catalog_id']
    return {'domain':value['domain_id'],'domain_version':value['domain_version'],
            'binding':value['catalog_id'],
            'request_state':hashlib.sha256(encoded(frame).encode()).hexdigest()}


def assert_current_request(harness,session_id,request,*,scope=None):
    """Pure deterministic frame/mapping check, called inside write transactions.

    The harness depends on domain contracts, not on the HTTP gate or Hermes.
    Wire schema validation additionally occurs in the integration adapter.
    """
    frame=request_binding(harness,session_id)
    public=json.loads(request['messages'][1]['content'])
    if not frame:
        if 'binding' in public or 'request_state' in public:
            raise ContractError('stale_request')
        return
    if any(public.get(key)!=value for key,value in frame.items()):
        raise ContractError('stale_request')
    state=harness.state(session_id)
    authorized=harness.complete_choices(session_id)
    if scope is not None:
        from learning_os.harness.diagnostic_scope import DiagnosticScope
        if type(scope) is not DiagnosticScope:raise ContractError('diagnostic_scope_not_authorized')
        scope.current(harness,session_id,scope.operation_id)
        authorized=['hint:H1']
    attempt=harness.attempt(state['current_attempt']) if state['current_attempt'] else None
    verification=attempt['verification'] if attempt else {}
    expected={'phase':state['phase'],'hint_level':state['hint_level'],'target':state['target']['instruction'],
              'source_visibility':'hidden','authorized_instruction_ids':authorized,
              'verdict':attempt['status'] if attempt else None,
              'failed':sorted(k for k,v in verification.get('checks',{}).items() if v is False),
              'missing':verification.get('missing',[]),'diagnosis':attempt['diagnosis'] if attempt else None}
    if any(public.get(key)!=value for key,value in expected.items()):
        raise ContractError('stale_request')
    if set(public)-set(frame)-set(expected)-{'validation_error','instruction_choices'}:
        raise ContractError('stale_request')
    pack=resolve_pack(harness,session_id)
    prefix=f'{pack.domain_id}@{pack.version}/'
    canonical={prefix+identity:pack.canonical('hint',identity[5:]) if identity.startswith('hint:')
               else pack.canonical(identity,state['hint_level']) for identity in expected['authorized_instruction_ids']}
    if public.get('instruction_choices')!=canonical:
        raise ContractError('instruction_mapping_mismatch')
