"""State-limited wire IDs; canonical TutorTurn text remains owned by the harness.

This is an adapter contract, not another state machine. The harness revalidates
the resolved turn transactionally before any accepted instruction is persisted.
"""
import copy
import json

from learning_os.harness.contracts import ContractError, DIAGNOSES, TutorTurn
from learning_os.harness.policy import canonical_instruction


class SelectionError(ContractError):
    pass


def canonical(public, action, hint):
    if 'binding' in public:
        from learning_os.domains.registry import get_pack
        try:
            try:return get_pack(public['domain'],public['domain_version']).canonical(action,hint)
            except ValueError:
                from learning_os.domains.extended_packs import canonical_for
                return canonical_for(public['domain'],public['domain_version'],action,hint)
        except (ValueError,KeyError):raise SelectionError('selection_not_authorized') from None
    if public.get('domain') == 'integer_addition_v1':
        if action=='hint':
            if hint!='H1': raise SelectionError('selection_not_authorized')
            from learning_os.domains.arithmetic import H1
            return H1
        if action=='attempt': return 'Apresente sua soma e o total de fósforos.'
    elif public.get('domain') is not None:
        raise SelectionError('selection_not_authorized')
    return canonical_instruction(action,hint)


def choices(public):
    phase, hint = public['phase'], public['hint_level']
    permitted = {'stop': ('stop', hint)}
    if public.get('verdict') == 'incorrect':
        if phase == 'Diagnose':
            levels = ('none', 'H0', 'H1', 'H2', 'H3', 'H4')
            if hint not in levels:
                raise SelectionError('selection_not_authorized')
            permitted.update({'hint:' + level: ('hint', level) for level in levels[1:]
                              if levels.index(level) >= levels.index(hint)})
        elif phase == 'Intervene':
            permitted['retry'] = ('retry', hint)
    if phase not in ('ClosedAttempt', 'Diagnose', 'Intervene'):
        raise SelectionError('selection_not_authorized')
    if 'authorized_instruction_ids' in public:
        narrowed=public['authorized_instruction_ids']
        if (not isinstance(narrowed,list) or any(not isinstance(v,str) for v in narrowed)
                or len(narrowed)!=len(set(narrowed)) or any(v not in permitted for v in narrowed)):
            raise SelectionError('selection_not_authorized')
        permitted={identity:pair for identity,pair in permitted.items() if identity in narrowed}
    if 'binding' in public:
        from learning_os.domains.registry import get_pack
        try:
            try:ids=get_pack(public['domain'],public['domain_version']).descriptor()['canonical_instruction_ids']
            except ValueError:
                from learning_os.domains.extended_packs import instruction_ids
                ids=instruction_ids(public['domain'],public['domain_version'])
        except (ValueError,KeyError):raise SelectionError('selection_not_authorized') from None
        if any(identity not in ids for identity in permitted):
            raise SelectionError('selection_not_authorized')
        prefix=f"{public['domain']}@{public['domain_version']}/"
        permitted={prefix+identity:pair for identity,pair in permitted.items()}
    return permitted


def schema(public):
    return {'type': 'object', 'additionalProperties': False,
            'required': ['instruction_id', 'diagnosis'],
            'properties': {'instruction_id': {'type': 'string', 'enum': list(choices(public))},
                           'diagnosis': {'type': 'string', 'enum': (['none','sem_execucao'] if 'binding' in public
                                                                  else ['none', *DIAGNOSES])}}}


def project(request):
    value = copy.deepcopy(request)
    public = json.loads(value['messages'][1]['content'])
    public.pop('permitted_instructions', None)
    public.pop('permitted_instruction', None)
    public['instruction_choices'] = {identity: canonical(public, action, hint)
                                     for identity, (action, hint) in choices(public).items()}
    value['messages'][1]['content'] = json.dumps(public, ensure_ascii=False, sort_keys=True)
    value['messages'][0]['content'] += (' Select instruction_id from instruction_choices. Supply only '
        'instruction_id and diagnosis (none for stop). The harness supplies all instruction text.')
    value['tools'][0]['function']['parameters'] = schema(public)
    return value


def is_selection_request(request):
    return 'instruction_id' in request['tools'][0]['function']['parameters'].get('properties', {})


def validate_mapping(request):
    public=json.loads(request['messages'][1]['content'])
    if request['tools'][0]['function']['parameters']!=schema(public):
        raise SelectionError('selection_not_authorized')
    allowed=choices(public)
    expected={key:canonical(public,action,hint) for key,(action,hint) in allowed.items()}
    if public.get('instruction_choices')!=expected:
        raise SelectionError('selection_not_authorized')
    return allowed


def resolve(arguments, request):
    if not isinstance(arguments, dict) or set(arguments) != {'instruction_id', 'diagnosis'}:
        raise SelectionError('arguments_schema')
    identity, diagnosis = arguments['instruction_id'], arguments['diagnosis']
    if not isinstance(identity, str) or not isinstance(diagnosis, str) or diagnosis not in ('none', *DIAGNOSES):
        raise SelectionError('arguments_schema')
    public = json.loads(request['messages'][1]['content'])
    allowed = validate_mapping(request)
    if identity not in allowed:
        raise SelectionError('selection_not_authorized')
    action, hint = allowed[identity]
    if 'binding' in public and action!='stop' and diagnosis!='sem_execucao':
        raise SelectionError('selection_not_authorized')
    if (action == 'stop') != (diagnosis == 'none'):
        raise SelectionError('arguments_schema')
    return TutorTurn.parse({'phase': public['phase'], 'action_kind': action,
        'instruction': canonical(public, action, hint), 'source_visibility': 'hidden',
        'hint_level': hint, 'diagnosis': None if diagnosis == 'none' else diagnosis})


def selection(turn, *, request=None):
    """Only for an already resolved/validated turn; never infer from free text."""
    if request is not None:
        allowed=validate_mapping(request)
        matches=[identity for identity,pair in allowed.items() if pair==(turn.action_kind,turn.hint_level)]
        if len(matches)!=1:raise SelectionError('selection_not_authorized')
        candidate={'instruction_id':matches[0],'diagnosis':turn.diagnosis or 'none'}
        if resolve(candidate,request)!=turn:raise SelectionError('selection_not_authorized')
        return candidate
    return {'instruction_id': 'hint:' + turn.hint_level if turn.action_kind == 'hint' else turn.action_kind,
            'diagnosis': turn.diagnosis or 'none'}
