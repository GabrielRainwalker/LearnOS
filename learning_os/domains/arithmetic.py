"""One approved exact-integer addition exercise. No eval, floats or LLM oracle."""
import re
from dataclasses import dataclass
from learning_os.harness.contracts import ContractError, Target

QUANTITIES=('total_matches',)
H1='Confira a soma, considerando um grupo de cada vez.'


@dataclass(frozen=True)
class Verification:
    checks: dict
    missing: tuple
    status: str


def number(value):
    if type(value) is int and 0<=value<=1000000: return value
    if isinstance(value,str) and re.fullmatch(r'(?:0|[1-9][0-9]{0,6})',value) and int(value)<=1000000: return int(value)
    raise ContractError('invalid integer')


def verify(values, production=None):
    if not isinstance(values,dict) or not set(values).issubset(QUANTITIES): raise ContractError('invalid quantities')
    checks={k:number(v)==sum((5,7,2)) for k,v in values.items()}
    missing=tuple(k for k in QUANTITIES if k not in values)
    status='incomplete' if missing else 'correct' if all(checks.values()) else 'incorrect'
    if production is not None:
        if '=' not in production: return Verification(checks,missing,'incomplete')
        match=re.fullmatch(r'\s*(\d{1,7})\s*\+\s*(\d{1,7})\s*\+\s*(\d{1,7})\s*=\s*(\d{1,7})\s*',production)
        if not match or sorted(map(int,match.groups()[:3]))!=[2,5,7] or (not missing and int(match[4])!=number(values['total_matches'])):
            return Verification({'representation':False,**checks},missing,'incorrect' if not missing else 'incomplete')
    return Verification(checks,missing,status)


def target():
    return Target('kiselev_integer_addition_v1','kiselev-p25-addition',
        'Determine o total de fósforos. Registre a soma dos três grupos e o resultado, no formato de uma igualdade.',
        'consultar',('closed_production',))
