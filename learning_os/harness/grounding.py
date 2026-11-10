"""Stateless anchored-source policy, independent of models and learner evidence.

This module derives support, never truth or mastery. Its deliberately bounded
polynomial equation checker does not execute Python, parse functions, infer
notation mappings or accept caller-authored equivalence certificates.
"""
import re
from fractions import Fraction
from itertools import combinations


class GroundingError(ValueError):
    pass


def _clean(value):
    result={term:n for term,n in value.items() if n}
    if len(result)>32 or any(len(t)>4 or n.numerator.bit_length()>128 or n.denominator.bit_length()>128
                            for t,n in result.items()):raise GroundingError('equation_complexity_limit')
    return result


def _add(a,b,sign=1):
    result=dict(a)
    for term,n in b.items():result[term]=result.get(term,Fraction(0))+sign*n
    return _clean(result)


def _mul(a,b):
    result={}
    for ta,na in a.items():
        for tb,nb in b.items():
            term=tuple(sorted(ta+tb));result[term]=result.get(term,Fraction(0))+na*nb
    return _clean(result)


class _Polynomial:
    def __init__(self,tokens):self.tokens=tokens;self.pos=0;self.depth=0

    def peek(self):return self.tokens[self.pos] if self.pos<len(self.tokens) else None

    def take(self):
        token=self.peek()
        if token is None:raise GroundingError('equation_incomplete')
        self.pos+=1;return token

    def expression(self):
        result=self.product()
        while self.peek() in ('+','-'):
            op=self.take();result=_add(result,self.product(),1 if op=='+' else -1)
        return result

    def product(self):
        result=self.unary()
        while self.peek() in ('*','/'):
            op=self.take();other=self.unary()
            if op=='*':result=_mul(result,other)
            else:
                if set(other)!={()} or other[()]==0:raise GroundingError('symbolic_division_unsupported')
                result=_clean({t:n/other[()] for t,n in result.items()})
        return result

    def unary(self):
        if self.peek() in ('+','-'):
            sign=self.take();value=self.unary()
            return value if sign=='+' else {t:-n for t,n in value.items()}
        return self.power()

    def power(self):
        result=self.atom()
        if self.peek()=='^':
            self.take();exponent=self.take()
            if exponent not in ('1','2','3','4'):raise GroundingError('equation_power_unsupported')
            base=result
            for _ in range(int(exponent)-1):result=_mul(result,base)
        return result

    def atom(self):
        token=self.take()
        if token=='(':
            self.depth+=1
            if self.depth>8:raise GroundingError('equation_depth_limit')
            value=self.expression()
            if self.take()!=')':raise GroundingError('equation_parenthesis_invalid')
            self.depth-=1;return value
        if token.isdecimal() and token.isascii():
            if len(token)>10:raise GroundingError('equation_number_limit')
            return _clean({():Fraction(int(token))})
        if (token[0].isalpha() and token.isalnum() and len(token)<=24
                and token.lower() not in ('nan','inf','infinity','true','false','none')):
            return {(token,):Fraction(1)}
        raise GroundingError('equation_token_unsupported')


def _equation(value):
    if type(value) is not str or not 1<=len(value)<=512:raise GroundingError('equation_size_limit')
    tokens=re.findall(r'[0-9]+|[^\W\d_][^\W_]*|[+*/()^=\-]',value)
    if len(tokens)>128 or ''.join(tokens)!=''.join(value.split()) or tokens.count('=')!=1:
        raise GroundingError('equation_not_supported')
    index=tokens.index('=');left=_Polynomial(tokens[:index]);right=_Polynomial(tokens[index+1:])
    result=_add(left.expression(),right.expression(),-1)
    if left.peek() is not None or right.peek() is not None or not any(result):
        raise GroundingError('equation_not_supported')
    leading=result[sorted(result)[0]]
    return tuple((t,(n/leading).numerator,(n/leading).denominator) for t,n in sorted(result.items()))


def equivalent_equations(a,b):
    """True/False for supported equations; None means unverified, never proof."""
    try:return _equation(a)==_equation(b)
    except (GroundingError,ArithmeticError):return None


def assess(claim,evidence,links,lineage,*,requires_visual=False):
    if type(claim) is not str or not claim.strip() or len(claim)>4000 or type(requires_visual) is not bool:
        raise GroundingError('claim_invalid')
    if any(type(v) is not list for v in (evidence,links,lineage)) or any(len(v)>32 for v in (evidence,links,lineage)):
        raise GroundingError('grounding_size_invalid')
    items={};source_hashes={}
    for item in evidence:
        if (type(item) is not dict or set(item)!={'id','source_id','source_hash','verbatim','modality','confidence'}
                or any(type(item[k]) is not str or not item[k] for k in item)
                or not re.fullmatch('[a-f0-9]{64}',item['source_hash'])
                or len(item['verbatim'])>100000 or len(item['id'])>256 or len(item['source_id'])>256
                or item['modality'] not in ('prose','equation','figure','caption','table','example')
                or item['confidence'] not in ('high','medium','low','failed') or item['id'] in items):
            raise GroundingError('evidence_invalid')
        if source_hashes.get(item['source_id'],item['source_hash'])!=item['source_hash']:
            raise GroundingError('source_identity_conflict')
        source_hashes[item['source_id']]=item['source_hash'];items[item['id']]=item
    pairs={}
    for record in lineage:
        if (type(record) is not dict or set(record)!={'sources','lineage','reason','author'}
                or type(record['sources']) is not list or len(record['sources'])!=2
                or any(type(s) is not str or s not in source_hashes for s in record['sources'])
                or record['sources'][0]==record['sources'][1] or record['author']!='human'
                or record['lineage'] not in ('independent','derivative','unknown')
                or type(record['reason']) is not str or not record['reason'].strip() or len(record['reason'])>2000):
            raise GroundingError('lineage_review_invalid')
        key=tuple(sorted(record['sources']))
        if key in pairs:raise GroundingError('lineage_review_duplicate')
        pairs[key]=record['lineage']
    selected=[];equivalence={};support=[];contradiction=False
    for link in links:
        if (type(link) is not dict or set(link)!={'evidence_id','anchor','relation','author'}
                or type(link['evidence_id']) is not str or link['evidence_id'] not in items
                or link['evidence_id'] in equivalence or link['author'] not in ('rule','human','model')
                or link['relation'] not in ('supports','contradicts','mentions','illustrates','instantiates','ambiguous_support')
                or type(link['anchor']) is not str or not link['anchor'].strip()
                or link['anchor'] not in items[link['evidence_id']]['verbatim']):
            raise GroundingError('claim_anchor_invalid')
        item=items[link['evidence_id']]
        if item['modality']=='figure' and link['relation']!='illustrates':raise GroundingError('figure_cannot_support_text')
        verified=(item['modality']=='equation' and equivalent_equations(claim,link['anchor']) is True)
        equivalence[item['id']]='verified' if verified else 'unverified'
        selected.append(item)
        if link['relation']=='supports':support.append(item)
        contradiction|=link['relation']=='contradicts'
    sources={i['source_id'] for i in support}
    relationships=[pairs.get(tuple(sorted(p)),'unknown') for p in combinations(sorted(sources),2)]
    independent=bool(relationships) and all(v=='independent' for v in relationships)
    strength='weak'
    if independent and support and all(i['confidence']=='high' and equivalence[i['id']]=='verified' for i in support):strength='strong'
    elif independent and support and all(i['confidence'] in ('high','medium') for i in support):strength='moderate'
    if contradiction:status='conflict'
    elif any(i['confidence']=='failed' for i in selected):status='extract_incomplete'
    elif requires_visual and not any(i['modality']=='figure' for i in selected):status='visual_unresolved'
    elif not support:status='ambiguous'
    elif len(sources)==1:status='single_source'
    elif len({source_hashes[s] for s in sources})!=len(sources) or 'derivative' in relationships:status='repeated_lineage'
    elif independent and all(equivalence[i['id']]=='verified' for i in support):status='common'
    else:status='corroboration_unchecked'
    if status in ('conflict','extract_incomplete','visual_unresolved','repeated_lineage','ambiguous'):strength='weak'
    return {'support_status':status,'support_strength':strength,'evidence_ids':sorted(equivalence),
        'equivalence':equivalence,'meaning':'source_support_not_world_truth'}


def public_view(store,evidence_ids):
    """Called only with the explicit public IDs of an authorized source view.

    Existing rows have no reviewed pairwise independence or relation metadata.
    Do not infer either from document names, a stored `common` label or a model.
    Their original claims/anchors remain separate from the new derived result.
    """
    if (type(evidence_ids) is not list or not evidence_ids or len(evidence_ids)>32
            or any(type(k) is not str for k in evidence_ids) or len(set(evidence_ids))!=len(evidence_ids)):
        raise GroundingError('public_evidence_invalid')
    with store.lock:
        db=store.db;claims=set();items=[]
        for key in evidence_ids:
            row=db.execute('''SELECT e.id,e.source_id,s.hash source_hash,e.verbatim,e.modality,e.confidence
                FROM source_evidence e JOIN sources s ON s.id=e.source_id WHERE e.id=?''',(key,)).fetchone()
            if not row:raise GroundingError('public_evidence_missing')
            items.append(dict(row))
            claims.update(r[0] for r in db.execute('SELECT claim_id FROM source_links WHERE evidence_id=?',(key,)))
        result=[]
        for key in sorted(claims):
            row=db.execute('SELECT normalized_text FROM source_claims WHERE id=?',(key,)).fetchone()
            if not row:raise GroundingError('public_claim_missing')
            links=[{'evidence_id':r['evidence_id'],'anchor':r['anchor'],'relation':'supports','author':'rule'}
                   for r in db.execute('SELECT evidence_id,anchor FROM source_links WHERE claim_id=?',(key,))
                   if r['evidence_id'] in evidence_ids]
            # No private or other-domain link is followed to expand this view.
            assessment=assess(row[0],items,links,[])
            result.append({'claim_id':key,'normalized_text':row[0],'layer':'registered_source_synthesis',
                'label':'Síntese registrada; não substitui o texto original.',**assessment})
        return result
