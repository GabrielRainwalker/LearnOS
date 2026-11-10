"""Inactive, bounded trusted extensions; not registry or source approval.

No package here can create a session, write evidence or execute learner code.
Activation requires reviewed source bindings and the shared harness integration.
The legacy registry/verifier bytes remain untouched.
"""
import hashlib
import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path

from learning_os.domains.contracts import InputField
from learning_os.harness.contracts import ContractError, LearnerSubmission, Target

_VERSIONS={'integer_addition_v2':2,'uniform_motion_v1':1,'python_trace_v1':1}
_ATTEMPTS={'integer_addition_v2':'Some os grupos e registre uma igualdade com as parcelas e o total.',
    'uniform_motion_v1':'Determine a distância em metros no movimento de velocidade constante; registre a conta e a unidade.',
    'python_trace_v1':'Sem executar código, preveja os valores de total após cada atualização no trecho de referência.'}
_HINTS={'integer_addition_v2':'Confira a soma, considerando um grupo de cada vez.',
    'uniform_motion_v1':'Confira a relação entre distância, velocidade e intervalo de tempo.',
    'python_trace_v1':'Confira como o valor da variável muda em cada passo.'}


def instruction_ids(domain,version):
    if type(version) is not int or type(domain) is not str or _VERSIONS.get(domain)!=version:
        raise ContractError('domain_package_not_supported')
    return ('attempt','retry','stop','hint:H1')


def canonical_for(domain,version,action,hint='none'):
    instruction_ids(domain,version)
    if action not in ('attempt','retry','stop','hint') or hint not in ('none','H1') or (action=='hint' and hint!='H1'):
        raise ContractError('unsupported_domain_instruction')
    if action=='hint':return _HINTS[domain]
    if action=='attempt':return _ATTEMPTS[domain]
    if action=='retry':return 'Apresente sua nova produção no formato solicitado.'
    return 'Encerre esta tentativa.'


def _encoded(value):
    return json.dumps(value,sort_keys=True,ensure_ascii=True,separators=(',',':'))


def _integer(value,maximum=1000000):
    if type(value) is int and 0<=value<=maximum:return value
    if type(value) is str and re.fullmatch(r'(?:0|[1-9][0-9]{0,6})',value) and int(value)<=maximum:return int(value)
    raise ContractError('extended_integer_invalid')


def _parameter(value,maximum):
    if type(value) is not int or not 0<=value<=maximum:
        raise ContractError('extended_parameter_invalid')
    return value


@dataclass(frozen=True)
class Verification:
    checks: dict
    missing: tuple
    status: str


@dataclass(frozen=True)
class ExtendedPack:
    domain_id: str
    version: int
    logical_id: str
    retention: str
    parameters: tuple
    supported_hint_levels: tuple = ('H1',)

    @property
    def input_fields(self):
        return ({'integer_addition_v2':(InputField('total','integer','count'),),
                 'uniform_motion_v1':(InputField('distance_m','integer','m'),),
                 'python_trace_v1':(InputField('trace','integer_sequence',''),)})[self.domain_id]

    @property
    def representation(self):
        return {'integer_addition_v2':'bounded_addend_equality',
                'uniform_motion_v1':'constant_speed_equality',
                'python_trace_v1':'trusted_reference_trace'}[self.domain_id]

    @property
    def activity_type(self):
        return self.representation

    def target(self):
        instruction=canonical_for(self.domain_id,self.version,'attempt')
        slots=('closed_production','novel_execution','later_retrieval') if self.retention=='fluente' else ('closed_production',)
        return Target(self.domain_id,self.logical_id,instruction,self.retention,slots)

    def public_parameters(self):
        if self.domain_id=='integer_addition_v2':return {'domain':self.domain_id,'operands':list(self.parameters)}
        if self.domain_id=='uniform_motion_v1':
            return {'domain':self.domain_id,'speed_m_s':self.parameters[0],'duration_s':self.parameters[1],'unit':'m'}
        start,*increments=self.parameters
        code=f'total = {start}\nfor increment in {increments!r}:\n    total = total + increment'
        return {'domain':self.domain_id,'reference_code':code,'execution':'disabled'}

    def canonical(self,action,hint='none'):
        return canonical_for(self.domain_id,self.version,action,hint)

    def submission_schema(self):
        key=self.input_fields[0].name
        numeric={'oneOf':[{'type':'integer','minimum':0,'maximum':1000000},
                          {'type':'string','pattern':r'^(?:0|[1-9][0-9]{0,5}|1000000)$'}]}
        value={'type':'string','pattern':r'^[0-9]{1,7}(?:\s*,\s*[0-9]{1,7}){0,3}$','maxLength':64} if key=='trace' else numeric
        return {'type':'object','additionalProperties':False,'required':['production','values'],
            'properties':{'production':{'type':'string','minLength':1,'maxLength':8000},
                'values':{'type':'object','additionalProperties':False,'properties':{key:value}}}}

    def parse_submission(self,raw):
        value=LearnerSubmission.parse(raw,quantities=tuple(f.name for f in self.input_fields))
        self.verify(value.values)
        return value

    def verify(self,values,production=None):
        key=self.input_fields[0].name
        if type(values) is not dict or set(values)-{key}:raise ContractError('invalid quantities')
        checks={};missing=() if key in values else (key,)
        if key in values:
            if key=='trace':
                raw=values[key]
                count=len(self.parameters)-1
                if type(raw) is not str or len(raw)>64 or not re.fullmatch(r'[0-9]{1,7}(?:\s*,\s*[0-9]{1,7}){0,3}',raw):
                    raise ContractError('trace_representation_invalid')
                actual=tuple(_integer(s.strip()) for s in raw.split(','))
                if len(actual)>count:raise ContractError('trace_representation_invalid')
                if len(actual)<count:return Verification({},('trace',),'incomplete')
                # This is arithmetic over a fixed trusted template, never an
                # interpreter, AST evaluator or execution of supplied code.
                total=self.parameters[0];expected=[]
                for increment in self.parameters[1:]:total+=increment;expected.append(total)
                checks[key]=actual==tuple(expected)
            else:
                actual=_integer(values[key])
                expected=sum(self.parameters) if key=='total' else self.parameters[0]*self.parameters[1]
                checks[key]=actual==expected
        if production is not None:
            if type(production) is not str or len(production)>8000:raise ContractError('production_invalid')
            if not production.strip() or (key!='trace' and '=' not in production):
                return Verification(checks,missing,'incomplete')
            if key=='total':
                match=re.fullmatch(r'\s*([0-9]{1,6}(?:\s*\+\s*[0-9]{1,6}){1,5})\s*=\s*([0-9]{1,7})\s*',production)
                checks['representation']=bool(match and sorted(map(int,match[1].split('+')))==sorted(self.parameters)
                    and (missing or int(match[2])==actual))
            elif key=='distance_m':
                match=re.fullmatch(r'\s*(?:distance|distancia|distância)\s*=\s*([0-9]{1,4})\s*\*\s*([0-9]{1,4})\s*=\s*([0-9]{1,7})\s+m\s*',production)
                checks['representation']=bool(match and (int(match[1]),int(match[2]))==self.parameters
                    and (missing or int(match[3])==actual))
        return Verification(checks,missing,'incomplete' if missing else 'correct' if all(checks.values()) else 'incorrect')

    def descriptor(self):
        return {'domain_id':self.domain_id,'version':self.version,'activity_types':[self.activity_type],
            'input_fields':[asdict(f) for f in self.input_fields],'submission_schema':self.submission_schema(),
            'representations':[self.representation],'verified_error_fields':[self.input_fields[0].name]+(['representation'] if self.domain_id!='python_trace_v1' else []),
            'canonical_instruction_ids':['attempt','retry','stop','hint:H1'],'allowed_hint_levels':['H1'],
            'retention':self.retention,'required_slots':list(self.target().required_slots),
            'provenance_requirement':'reviewed_immutable_source_and_parameters',
            'verification_scope':'trusted_reference_trace_prediction_only' if self.domain_id=='python_trace_v1' else 'exact_numeric_and_representation_only',
            'learner_code_execution':False,'limitations':['conceptual_understanding_not_verified',
                'no_general_solver','no_learner_code_execution','no_new_mastery_or_review_rules']}

    @property
    def contract_hash(self):
        value={'descriptor':self.descriptor(),'target':asdict(self.target()),'parameters':self.parameters,
               'implementation':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
        return hashlib.sha256(_encoded(value).encode()).hexdigest()


def build_pack(value):
    if (type(value) is not dict or set(value)!={'domain_id','version','logical_id','retention','parameters'}
            or type(value['version']) is not int or type(value['logical_id']) is not str
            or not re.fullmatch('[a-z][a-z0-9-]{0,79}',value['logical_id'])
            or value['retention'] not in ('descartar','consultar','fluente') or type(value['parameters']) is not dict):
        raise ContractError('extended_package_invalid')
    domain=value['domain_id'];params=value['parameters']
    if domain=='integer_addition_v2' and value['version']==2:
        if set(params)!={'operands'} or type(params['operands']) is not list or not 2<=len(params['operands'])<=6:
            raise ContractError('extended_parameter_invalid')
        numbers=tuple(_parameter(v,999999) for v in params['operands'])
        if sum(numbers)>1000000:raise ContractError('extended_parameter_invalid')
    elif domain=='uniform_motion_v1' and value['version']==1:
        if set(params)!={'speed_m_s','duration_s'}:raise ContractError('extended_parameter_invalid')
        numbers=tuple(_parameter(params[k],1000) for k in ('speed_m_s','duration_s'))
        if min(numbers)<1:raise ContractError('extended_parameter_invalid')
    elif domain=='python_trace_v1' and value['version']==1:
        if (set(params)!={'start','increments'} or type(params['increments']) is not list
                or not 1<=len(params['increments'])<=4):raise ContractError('extended_parameter_invalid')
        numbers=(_parameter(params['start'],99),*(_parameter(v,9) for v in params['increments']))
    else:raise ContractError('domain_package_not_supported')
    return ExtendedPack(domain,value['version'],value['logical_id'],value['retention'],numbers)
