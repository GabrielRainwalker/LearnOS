"""Narrow trusted operation contract; never a model-authored pedagogical rule.

An operation may restrict the existing policy. It cannot expand it. The frame
is checked again under the harness write transaction before accepting a turn.
"""
import copy
import json
from dataclasses import asdict, dataclass
from learning_os.harness.contracts import ContractError, TutorTurn

H1='crystallography_v1@1/hint:H1'


@dataclass(frozen=True)
class DiagnosticScope:
    session_id: str
    operation_id: str
    request_state: str
    binding: str
    instruction_id: str=H1

    @classmethod
    def issue(cls,harness,session_id,operation_id):
        from learning_os.harness.domain_binding import request_binding
        frame=request_binding(harness,session_id)
        state=harness.state(session_id)
        attempt=harness.attempt(state['current_attempt']) if state['current_attempt'] else None
        if (frame.get('domain')!='crystallography_v1' or frame.get('domain_version')!=1
                or state['phase']!='Diagnose' or state['stopped'] or state['hint_level']!='none'
                or not attempt or attempt['status']!='incorrect' or attempt['diagnosis'] is not None
                or 'hint:H1' not in harness.complete_choices(session_id)
                or not isinstance(operation_id,str) or not 0<len(operation_id)<=128):
            raise ContractError('diagnostic_scope_not_authorized')
        return cls(session_id,operation_id,frame['request_state'],frame['binding'])

    def data(self):return asdict(self)

    @classmethod
    def restore(cls,value):
        if type(value) is not dict or set(value)!=set(cls.__dataclass_fields__):
            raise ContractError('diagnostic_scope_not_authorized')
        return cls(**value)

    def current(self,harness,session_id,operation_id):
        expected=type(self).issue(harness,session_id,operation_id)
        if self!=expected:raise ContractError('diagnostic_scope_not_authorized')

    def project(self,request):
        value=copy.deepcopy(request);p=json.loads(value['messages'][1]['content'])
        if (p.get('request_state')!=self.request_state or p.get('binding')!=self.binding
                or self.instruction_id!=H1 or 'hint:H1' not in p.get('authorized_instruction_ids',[])):
            raise ContractError('diagnostic_scope_not_authorized')
        p['authorized_instruction_ids']=['hint:H1']
        value['messages'][1]['content']=json.dumps(p,ensure_ascii=False,sort_keys=True)
        return value

    def check(self,harness,session_id,operation_id,request,payload=None):
        self.current(harness,session_id,operation_id)
        from learning_os.harness.domain_binding import assert_current_request
        assert_current_request(harness,session_id,request,scope=self)
        if payload is not None:
            turn=TutorTurn.parse(payload)
            if (turn.phase!='Diagnose' or turn.action_kind!='hint' or turn.hint_level!='H1'
                    or turn.diagnosis!='sem_execucao' or turn.source_visibility!='hidden'
                    or turn.instruction!=harness.canonical(session_id,'hint','H1')):
                raise ContractError('diagnostic_scope_not_authorized')
