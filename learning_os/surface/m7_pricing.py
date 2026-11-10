"""Versioned financial estimates. No invoice guarantee, credential or network API.

Legacy pricing/accounting remains untouched. Every new estimate names its price
snapshot; provider usage is evidence of tokens, never evidence of paid invoice.
"""
import hashlib
import json
from decimal import Decimal,InvalidOperation,ROUND_CEILING

ENDPOINT='https://api.moonshot.ai/v1/chat/completions'
BODY_LIMIT=2560
OUTPUT_LIMIT=1024
FIELDS=frozenset({'version','model','endpoint','currency','retrieved_at','expires_at',
    'input_usd_per_million','output_usd_per_million','cache_read_usd_per_million',
    'cache_write_usd_per_million','tax_treatment','billing_granularity','provider_rounding',
    'tax_bound','reasoning_accounting','write_accounting','source_snapshots','review'})


class FinanceError(ValueError):
    """Fixed codes only. Never exception values, provider prose or request text."""


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,allow_nan=False).encode()).hexdigest()


def invoice_preflight(evidence=None):
    # Legacy strict-policy verifier retained for regression/audit only; no longer
    # a mandatory M7 admission gate after the owner's explicit Path B revision.
    # No audited external cap verifier exists. User JSON, local estimates,
    # project budgets, prepaid balance and boolean claims cannot mint proof.
    raise FinanceError('invoice_cap_unproven')


def integer(value):
    if type(value) is not int or not 0<=value<=2_000_000:raise FinanceError('usage_unknown')
    return value


class PricingPolicy:
    def __init__(self,data):
        self._encoded=json.dumps(data,sort_keys=True,allow_nan=False)

    @property
    def data(self):return json.loads(self._encoded)

    @property
    def identity(self):return digest({k:v for k,v in self.data.items() if k!='review'})

    def validate(self,now):
        p=self.data
        if (set(p)!=FIELDS or p['model']!='kimi-k3' or p['endpoint']!=ENDPOINT or p['currency']!='USD'
                or p['tax_treatment']!='excluded' or p['reasoning_accounting']!='included_in_completion_tokens'
                or p['write_accounting']!='additive_conservative'
                or any(not p.get(k) for k in ('version','billing_granularity','provider_rounding','tax_bound','source_snapshots'))):
            raise FinanceError('pricing_incomplete')
        if (any(type(p[k]) is not int for k in ('retrieved_at','expires_at')) or type(now) not in (int,float)
                or not p['retrieved_at']<=now<p['expires_at']<=p['retrieved_at']+86400):
            raise FinanceError('pricing_expired')
        sources=p['source_snapshots']
        if not isinstance(sources,dict) or any(not isinstance(h,str) or len(h)!=64
                or any(c not in '0123456789abcdef' for c in h) for h in sources.values()):
            raise FinanceError('pricing_incomplete')
        r=p['review']
        if (not isinstance(r,dict) or set(r)!={'reviewer','snapshot_sha256','reviewed_at'}
                or not isinstance(r['reviewer'],str) or not r['reviewer'].strip()
                or r['snapshot_sha256']!=self.identity or type(r['reviewed_at']) is not int
                or not p['retrieved_at']<=r['reviewed_at']<=now):
            raise FinanceError('pricing_review_required')
        if not isinstance(p['cache_write_usd_per_million'],dict) or set(p['cache_write_usd_per_million'])!={'5m','1h'}:
            raise FinanceError('pricing_incomplete')
        for rate in [p[k] for k in ('input_usd_per_million','output_usd_per_million','cache_read_usd_per_million')]+list(p['cache_write_usd_per_million'].values()):
            self.rate(rate)
        if self.rate(p['tax_bound'])>1:raise FinanceError('pricing_incomplete')
        return self

    @staticmethod
    def rate(value):
        try:
            if not isinstance(value,str):raise InvalidOperation()
            rate=Decimal(value)
            if not rate.is_finite() or not 0<=rate<=10000:raise InvalidOperation()
            return rate
        except InvalidOperation:raise FinanceError('pricing_incomplete') from None

    @staticmethod
    def rounded(value):
        # USD per million tokens == micro-USD per token. This rounding is the
        # application's conservative convention, not asserted provider rounding.
        return int(value.to_integral_value(rounding=ROUND_CEILING))

    def estimate(self,size,now):
        self.validate(now);p=self.data
        if type(size) is not int or not 0<size<=BODY_LIMIT:raise FinanceError('request_too_large')
        input_rate=self.rate(p['input_usd_per_million'])+max(self.rate(v) for v in p['cache_write_usd_per_million'].values())
        amount=self.rounded((input_rate*(size+1024)+self.rate(p['output_usd_per_million'])*OUTPUT_LIMIT)
            *(1+self.rate(p['tax_bound'])))
        if not 0<amount<=50000:raise FinanceError('budget_exceeded')
        return amount

    def usage(self,usage,ttl,now):
        self.validate(now);p=self.data
        if (not isinstance(usage,dict) or set(usage)-{'prompt_tokens','completion_tokens','total_tokens',
                'cached_tokens','prompt_tokens_details','completion_tokens_details'} or ttl not in ('5m','1h')):
            raise FinanceError('usage_unknown')
        total_input,output=integer(usage.get('prompt_tokens')),integer(usage.get('completion_tokens'))
        if 'total_tokens' in usage and integer(usage['total_tokens'])!=total_input+output:raise FinanceError('usage_unknown')
        details=usage.get('prompt_tokens_details')
        if not isinstance(details,dict) or set(details)!={'cached_tokens','cache_write_tokens'}:
            raise FinanceError('usage_unknown')
        cached,written=integer(details['cached_tokens']),integer(details['cache_write_tokens'])
        if cached+written>total_input or ('cached_tokens' in usage and integer(usage['cached_tokens'])!=cached):
            raise FinanceError('usage_unknown')
        completion=usage.get('completion_tokens_details',{})
        if not isinstance(completion,dict) or set(completion)-{'reasoning_tokens'}:raise FinanceError('usage_unknown')
        reasoning=integer(completion['reasoning_tokens']) if 'reasoning_tokens' in completion else None
        if reasoning is not None and reasoning>output:raise FinanceError('usage_unknown')
        amount=self.rounded((self.rate(p['input_usd_per_million'])*(total_input-cached)
            +self.rate(p['cache_read_usd_per_million'])*cached
            +self.rate(p['cache_write_usd_per_million'][ttl])*written
            +self.rate(p['output_usd_per_million'])*output)*(1+self.rate(p['tax_bound'])))
        return {'input_tokens':total_input,'output_tokens':output,'cached_tokens':cached,
            'cache_write_tokens':written,'reasoning_tokens':reasoning,'cache_ttl':ttl,
            'estimated_micro_usd':amount,'pricing_snapshot':self.identity,
            'cost_kind':'additive_conservative_application_estimate','provider_invoice_verified':False}
