import copy
import unittest
from learning_os.surface.m7_pricing import PricingPolicy,FinanceError,invoice_preflight
from tests.learning_os.m7_finance_fixture import policy_data,NOW


class PricingPolicyTests(unittest.TestCase):
    def policy(self,**changes):
        data=policy_data();data.update(changes);return PricingPolicy(data)

    def test_review_expires_within_24_hours(self):
        policy=self.policy();policy.validate(NOW)
        for now in (NOW-1,NOW+86400):
            with self.assertRaises(FinanceError):policy.validate(now)

    def test_overlong_window_and_missing_rate_refused(self):
        for changes in ({'expires_at':NOW+86401},{'output_usd_per_million':None}):
            with self.assertRaises(FinanceError):self.policy(**changes).validate(NOW)

    def test_missing_granularity_or_human_review_blocks_real_policy(self):
        for changes in ({'billing_granularity':None},{'review':None}):
            with self.assertRaises(FinanceError):self.policy(**changes).validate(NOW)

    def test_local_reservation_is_an_estimate_not_tokenizer_or_invoice_cap(self):
        amount=self.policy().estimate(2560,NOW)
        self.assertEqual(amount,47616)
        with self.assertRaises(FinanceError):self.policy().estimate(2561,NOW)
        with self.assertRaises(FinanceError):self.policy(output_usd_per_million='100').estimate(2446,NOW)

    def test_false_external_guarantees_never_admit(self):
        for value in (True,{'proven':True},{'provider_budget':0.05},{'signed':True},None):
            with self.assertRaisesRegex(FinanceError,'invoice_cap_unproven'):invoice_preflight(value)

    def test_cache_ttls_and_reasoning_are_charged_conservatively(self):
        usage={'prompt_tokens':600,'completion_tokens':900,'total_tokens':1500,
            'prompt_tokens_details':{'cached_tokens':100,'cache_write_tokens':200},
            'completion_tokens_details':{'reasoning_tokens':700}}
        p=self.policy();a=p.usage(usage,'5m',NOW);b=p.usage(usage,'1h',NOW)
        self.assertEqual(a['estimated_micro_usd'],15630)
        self.assertEqual(b['estimated_micro_usd'],16230)
        self.assertEqual(a['reasoning_tokens'],700)
        self.assertFalse(a['provider_invoice_verified'])

    def test_unknown_usage_fields_ttl_and_overlapping_counts_fail_closed(self):
        base={'prompt_tokens':600,'completion_tokens':900,'total_tokens':1500,
            'prompt_tokens_details':{'cached_tokens':100,'cache_write_tokens':200}}
        for patch in ({'extra_charge':1},{'total_tokens':5},
                {'prompt_tokens_details':{'cached_tokens':500,'cache_write_tokens':200}},
                {'prompt_tokens_details':{'cached_tokens':100,'new_billing':1}},
                {'completion_tokens_details':{'reasoning_tokens':901}},
                {'completion_tokens_details':{'reasoning_tokens':True}}):
            with self.assertRaises(FinanceError):self.policy().usage({**base,**patch},'5m',NOW)
        with self.assertRaises(FinanceError):self.policy().usage(base,'24h',NOW)

    def test_missing_cache_breakdown_is_unknown_not_free(self):
        with self.assertRaises(FinanceError):self.policy().usage({'prompt_tokens':10,'completion_tokens':1},'5m',NOW)

    def test_optional_reasoning_count_stays_unknown(self):
        result=self.policy().usage({'prompt_tokens':10,'completion_tokens':1,
            'prompt_tokens_details':{'cached_tokens':0,'cache_write_tokens':0}},'5m',NOW)
        self.assertIsNone(result['reasoning_tokens'])

    def test_review_is_hash_bound_and_snapshot_is_immutable(self):
        data=policy_data();p=PricingPolicy(data);data['input_usd_per_million']='0'
        self.assertEqual(p.data['input_usd_per_million'],'3.00')
        changed=copy.deepcopy(p.data);changed['input_usd_per_million']='0'
        with self.assertRaises(FinanceError):PricingPolicy(changed).validate(NOW)

    def test_reviewed_tax_headroom_cannot_silently_increase_budget(self):
        data=policy_data();data['tax_bound']='0.06'
        from learning_os.surface.m7_pricing import digest
        data['review']['snapshot_sha256']=digest({k:v for k,v in data.items() if k!='review'})
        with self.assertRaisesRegex(FinanceError,'budget_exceeded'):PricingPolicy(data).estimate(2560,NOW)


if __name__=='__main__':unittest.main()
