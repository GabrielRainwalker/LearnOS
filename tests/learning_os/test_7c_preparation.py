"""Preparation is an unsigned review packet, never financial authority."""
import copy
import hashlib
import json
import unittest
from pathlib import Path

from learning_os.surface.m7_pricing import PricingPolicy,FinanceError,digest
from learning_os.surface.m7_risk import approved_policy,real_preflight
from learning_os.surface.projection import PROJECT
from learning_os.surface.run_evidence import verify_run
from tests.learning_os import test_m7_risk as prior

ROOT=PROJECT/'docs/setup/learning-os-7c-preparation/2026-10-24-v1'


class PreparationTests(unittest.TestCase):
    def test_certified_baseline_is_sealed_not_rewritten_or_promoted(self):
        r=verify_run(PROJECT/'docs/setup/learning-os-risk-revision-runs/263110b323bd4036bf3d31d091a04eb2')
        self.assertEqual((r['python_tests'],r['browser_renderer_checks'],r['completed_stages']),(907,998,108))
        self.assertFalse(r['full_certification']);self.assertFalse(r['fourth_grant_permitted'])

    def test_three_real_journals_are_readonly_and_original_hold_stays_unknown(self):
        from learning_os.surface.m7_accounting import historical_set,DURABLE_ROOT
        h=historical_set();before=[hashlib.sha256(p.read_bytes()).hexdigest() for p in h.paths]
        self.assertEqual(len(h.rows),3)
        first=h.rows[0]
        self.assertEqual(first['status'],'unresolved');self.assertEqual(first['reserved_micro_usd'],44070)
        self.assertEqual(first['reason'],'provider_timeout');self.assertIsNone(first['cost_micro_usd'])
        self.assertIsNone(first['usage_json']);self.assertIsNotNone(first['dispatched'])
        h.verify();self.assertEqual(before,[hashlib.sha256(p.read_bytes()).hexdigest() for p in h.paths])
        self.assertFalse(DURABLE_ROOT.exists())

    def test_missing_invoice_or_user_dashboard_report_is_not_reconciliation(self):
        evidence=json.loads((PROJECT/'docs/setup/learning-os-unresolved-smoke-evidence.json').read_text())
        self.assertEqual(evidence['historical_dispatch_outcome'],'indeterminate')
        self.assertEqual(evidence['reservations'][0]['status'],'unresolved')
        # This check is evidence classification only. It exposes no settlement API.
        for claim in (None,{'dashboard':'nothing visible'},{'timeout':True}):
            with self.assertRaises(FinanceError):real_preflight({'evidence':claim})

    def test_sources_have_public_urls_timestamps_and_entity_hashes(self):
        s=json.loads((ROOT/'public-sources.json').read_text())
        self.assertEqual(len(s['sources']),9)
        for r in s['sources']:
            self.assertTrue(r['url'].startswith('https://platform.kimi.ai/docs/'))
            self.assertEqual(r['status'],200);self.assertEqual(len(r['entity_sha256']),64)
            self.assertTrue(r['retrieved_at_utc'].startswith('2026-10-24T13:32:'))
        self.assertNotIn('authorization',json.dumps(s).lower())

    def test_fresh_draft_is_incomplete_and_not_human_reviewed(self):
        p=PricingPolicy(json.loads((ROOT/'price-policy-draft.json').read_text()))
        self.assertIsNone(p.data['review']);self.assertIsNone(p.data['currency'])
        self.assertIsNone(p.data['tax_bound']);self.assertIsNone(p.data['provider_rounding'])
        self.assertLessEqual(p.data['expires_at']-p.data['retrieved_at'],86400)
        with self.assertRaisesRegex(FinanceError,'pricing_incomplete'):p.validate(p.data['retrieved_at'])
        for name,h in p.data['source_snapshots'].items():
            self.assertEqual(hashlib.sha256((ROOT/name).read_bytes()).hexdigest(),h)

    def test_exception_is_expiring_draft_and_cannot_authorize_a_call(self):
        e=json.loads((ROOT/'exception-proposal.json').read_text())
        self.assertTrue(e['historical_fourth_smoke_prohibition_acknowledged'])
        for field in ('legacy_fourth_smoke_permitted','unresolved_override','real_ticket_created','individual_call_authorization'):
            self.assertIs(e[field],False)
        self.assertIsNone(e['approved_by']);self.assertIsNone(e['executable_exception_record'])
        self.assertEqual(e['risk_policy_sha256'],approved_policy()['sha256'])
        with self.assertRaises(FinanceError):real_preflight(e)

    def test_recorded_prices_and_missing_contractual_currency_are_distinguished(self):
        p=json.loads((ROOT/'pricing-observation.json').read_text())
        self.assertEqual(p['observed_row'],['kimi-k3','$3.00 / MTok','$15.00 / MTok','$0.30 / MTok','$3.00 / MTok','$6.00 / MTok'])
        self.assertEqual(p['balance_api_documented_currency'],'USD')
        self.assertIsNone(p['contractual_currency_explicit_in_consulted_terms'])
        self.assertFalse(p['approved']);self.assertFalse(p['usage_is_final_invoice_evidence'])

    def test_historical_budget_carry_is_not_a_reconciled_invoice(self):
        from learning_os.surface.m7_accounting import historical_set
        rows=historical_set().rows
        carried=sum(max(r['reserved_micro_usd'],r['cost_micro_usd'] or 0) if r['status']=='unresolved'
            else r['cost_micro_usd'] for r in rows)
        self.assertEqual(carried,56991)
        self.assertEqual(carried+50000,106991)
        self.assertEqual(250000-carried-50000,143009)
        self.assertEqual(1000000-carried-50000,893009)


class AdditionalBindingTests(unittest.TestCase):
    setUp=prior.RiskPolicyTests.setUp
    choose=prior.RiskPolicyTests.choose
    approve=prior.RiskPolicyTests.approve
    reserve=prior.RiskPolicyTests.reserve
    def test_changed_valid_fingerprints_cannot_reuse_the_existing_proposal(self):
        changed=copy.deepcopy(self.binding)
        changed['fingerprints']['application']='b'*64
        with self.assertRaisesRegex(FinanceError,'request_identity_conflict'):
            self.store.propose(changed,self.price)
        self.assertEqual(self.store.records(),[])

    def test_reconciliation_claim_cannot_override_unresolved_history(self):
        prior.RiskPolicyTests.test_unresolved_history_is_not_reconciled_by_exception(self)


if __name__=='__main__':unittest.main()
