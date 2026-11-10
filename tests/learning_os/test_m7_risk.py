"""Prospective financial decisions, entirely synthetic; never a live grant."""
import copy
import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.m7_pricing import FinanceError, PricingPolicy, digest
from learning_os.surface.m7_accounting import Milestone7Accounting
from learning_os.surface.m7_risk import (approved_policy, confirmation, decision,
    approve_offline, reserve_offline, consume_offline, real_preflight)
from tests.learning_os.m7_finance_fixture import NOW, policy_data, synthetic_history, call_binding


class RiskPolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-7b-risk-')
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.history = synthetic_history(self.home / 'history')
        self.store = Milestone7Accounting._create_test(self.home / 'durable', self.history, lambda: NOW)
        self.addCleanup(lambda: self.store.close())
        self.price = PricingPolicy(policy_data())
        self.wire = b'synthetic serialized request'
        self.binding = call_binding(self.price)
        self.binding.update(wire_sha256=hashlib.sha256(self.wire).hexdigest(), wire_bytes=len(self.wire),
            reserved_micro_usd=self.price.estimate(len(self.wire), NOW))
        self.p = self.store.propose(self.binding, self.price)
        self.risk = approved_policy()
        # This is NOT an owner-approved exception. Only TEMP simulations accept it.
        self.exception = {'version': 'synthetic-prospective-exception-v1',
            'kind': 'one_prospective_diagnostic_not_legacy_fourth_smoke',
            'history_sha256': self.history.identity, 'proposal_sha256': self.p['binding_hash'],
            'risk_policy_sha256': self.risk['sha256'], 'expires_at': NOW + 250,
            'reviewer': 'SYNTHETIC OWNER', 'historical_records_unchanged': True,
            'unresolved_override': False}

    def choose(self, **changes):
        args = dict(store=self.store, ticket=self.p['ticket'], risk=self.risk,
            exception=self.exception, pricing=self.price, wire=self.wire)
        args.update(changes)
        return decision(**args)

    def approve(self, **changes):
        value = self.choose()
        args = dict(store=self.store, ticket=self.p['ticket'], risk=self.risk,
            exception=self.exception, pricing=self.price, wire=self.wire,
            human_confirmation=confirmation(value))
        args.update(changes)
        return approve_offline(**args)

    def reserve(self):
        self.approve()
        return reserve_offline(self.store, self.p['ticket'], self.price, self.wire)

    def test_policy_records_acceptance_but_neither_call_nor_exception(self):
        p = self.risk['policy']
        self.assertEqual(p['decision'], 'accept_residual_billing_risk')
        self.assertFalse(p['authorizes_call']); self.assertIsNone(p['prospective_exception'])
        self.assertFalse(p['requires_external_invoice_cap'])
        self.assertEqual(p['limits']['request_micro_usd'], 50000)
        self.assertEqual(p['limits']['session_micro_usd'], 250000)
        self.assertEqual(p['limits']['day_micro_usd'], 1000000)
        self.assertEqual(p['limits']['requests_per_day'], 18)
        self.assertEqual(p['limits']['rpm'], 3)

    def test_missing_risk_acceptance_denies(self):
        for value in (None, True, {}, {'accepted': True}):
            with self.assertRaises(FinanceError): self.choose(risk=value)

    def test_altered_policy_and_forged_hash_deny(self):
        r = copy.deepcopy(self.risk); r['policy']['limits']['request_micro_usd'] = 50001
        r['sha256'] = digest(r['policy'])
        with self.assertRaises(FinanceError): self.choose(risk=r)

    def test_missing_individual_confirmation_denies_without_reservation(self):
        for text in ('', 'yes', 'accept billing risk', 'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST'):
            with self.assertRaisesRegex(FinanceError, 'individual_approval_required'):
                self.approve(human_confirmation=text)
        self.assertEqual(self.store.records(), [])
        self.assertEqual(self.store.status(self.p['ticket'])['status'], 'proposed')

    def test_future_exception_is_explicit_and_cannot_override_history(self):
        for ex in (None, {}, {**self.exception, 'unresolved_override': True},
                {**self.exception, 'history_sha256': '0'*64},
                {**self.exception, 'kind': 'fourth_smoke'},
                {**self.exception, 'proposal_sha256': '0'*64},
                {**self.exception, 'expires_at': NOW}):
            with self.assertRaisesRegex(FinanceError, 'prospective_exception_required'):
                self.choose(exception=ex)

    def test_changed_request_body_denies_at_all_boundaries(self):
        with self.assertRaisesRegex(FinanceError, 'request_binding_changed'):
            self.choose(wire=self.wire+b'!')
        self.approve()
        with self.assertRaises(FinanceError): reserve_offline(self.store, self.p['ticket'], self.price, b'changed')
        reserve_offline(self.store, self.p['ticket'], self.price, self.wire)
        with self.assertRaises(FinanceError): consume_offline(self.store, self.p['ticket'], self.price, b'changed')

    def test_risk_acceptance_alone_cannot_reserve_or_consume(self):
        for operation in (reserve_offline, consume_offline):
            with self.assertRaisesRegex(FinanceError, 'individual_approval_required'):
                operation(self.store, self.p['ticket'], self.price, self.wire)

    def test_approval_reservation_consumption_are_durable_one_use(self):
        d = self.approve()
        self.assertEqual(d['binding_sha256'], self.p['binding_hash'])
        self.assertEqual(self.store.records(), [])
        reserve_offline(self.store, self.p['ticket'], self.price, self.wire)
        consume_offline(self.store, self.p['ticket'], self.price, self.wire)
        for operation in (reserve_offline, consume_offline):
            with self.assertRaises(FinanceError): operation(self.store, self.p['ticket'], self.price, self.wire)
        self.assertEqual(len(self.store.records()), 1)

    def test_duplicate_approval_and_conflicting_replay_deny(self):
        self.approve()
        with self.assertRaises(FinanceError): self.approve()
        self.assertEqual(self.store.propose(self.binding, self.price)['ticket'], self.p['ticket'])
        with self.assertRaises(FinanceError): self.store.propose({**self.binding,'wire_sha256':'f'*64}, self.price)

    def test_expired_price_and_expired_exception_block_after_approval(self):
        self.approve(); self.store.clock = lambda: NOW+251
        with self.assertRaises(FinanceError): reserve_offline(self.store, self.p['ticket'], self.price, self.wire)
        self.store.clock = lambda: NOW+86400
        with self.assertRaises(FinanceError): self.choose()

    def test_expired_ticket_cannot_be_approved(self):
        self.store.clock = lambda: NOW+301
        with self.assertRaises(FinanceError): self.approve()

    def test_unknown_price_fields_are_not_invented_under_risk_acceptance(self):
        p = policy_data(); p['tax_bound'] = None
        with self.assertRaises(FinanceError): self.choose(pricing=PricingPolicy(p))

    def test_estimated_budget_violation_still_blocks(self):
        p = policy_data(); p['output_usd_per_million'] = '100'
        p['review']['snapshot_sha256'] = digest({k:v for k,v in p.items() if k!='review'})
        with self.assertRaises(FinanceError): self.choose(pricing=PricingPolicy(p))

    def test_unresolved_history_is_not_reconciled_by_exception(self):
        history = synthetic_history(self.home/'unresolved-history', unresolved=True)
        self.store.close()
        self.store = Milestone7Accounting._create_test(self.home/'unresolved-store', history, lambda: NOW)
        self.p = self.store.propose(self.binding, self.price)
        self.exception.update(history_sha256=history.identity, proposal_sha256=self.p['binding_hash'])
        before = [p.read_bytes() for p in history.paths]
        with self.assertRaisesRegex(FinanceError,'historical_unresolved'): self.approve()
        self.assertEqual(before,[p.read_bytes() for p in history.paths])
        self.assertEqual(history.rows[0]['status'],'unresolved')

    def test_timeout_and_restart_preserve_hold_and_spent_identity(self):
        self.reserve(); consume_offline(self.store,self.p['ticket'],self.price,self.wire)
        self.store.uncertain(self.p['ticket'],'provider_timeout')
        rows = self.store.records(); self.store.close()
        self.store = Milestone7Accounting._open_test(self.home/'durable',self.history,lambda:NOW)
        self.assertEqual(self.store.records(),rows)
        with self.assertRaises(FinanceError): consume_offline(self.store,self.p['ticket'],self.price,self.wire)

    def test_restart_after_reserve_cannot_reuse_approval(self):
        self.reserve(); self.store.close()
        self.store = Milestone7Accounting._open_test(self.home/'durable',self.history,lambda:NOW)
        with self.assertRaises(FinanceError): consume_offline(self.store,self.p['ticket'],self.price,self.wire)
        self.assertEqual(self.store.records()[0]['status'],'unresolved')

    def test_audit_decisions_are_immutable_and_rollback_is_detected(self):
        before = self.store.path.read_bytes(); self.approve()
        with self.assertRaises(sqlite3.IntegrityError): self.store.db.execute("DELETE FROM m7_audit")
        self.store.close(); self.store.path.write_bytes(before)
        with self.assertRaises(FinanceError): Milestone7Accounting._open_test(self.home/'durable',self.history,lambda:NOW)

    def test_real_preflight_never_dispatches_even_with_all_synthetic_approvals(self):
        self.approve()
        with patch('socket.socket',side_effect=AssertionError('network forbidden')):
            for call in (self.store.authorize_real,self.store.dispatch_real):
                with self.assertRaisesRegex(FinanceError,'real_authorization_unavailable'):
                    call(self.p['ticket'], {'risk':self.risk,'individual_approval':True,'exception':self.exception})
        self.assertEqual(self.store.records(),[])

    def test_legacy_invoice_proof_is_not_a_revised_authorization(self):
        with self.assertRaisesRegex(FinanceError,'individual_approval_required'):
            real_preflight({'proven':True,'hard_limit':0.05})

    def test_confirmation_cannot_be_reused_for_another_ticket(self):
        old=confirmation(self.choose())
        other=self.store.propose({**self.binding,'request_id':'other-call'},self.price)
        self.p=other;self.exception['proposal_sha256']=other['binding_hash']
        with self.assertRaisesRegex(FinanceError,'individual_approval_required'):
            self.approve(human_confirmation=old)

    def test_missing_or_changed_policy_after_approval_blocks_reservation(self):
        self.approve()
        with patch('learning_os.surface.m7_risk.approved_policy',side_effect=FinanceError('risk_acceptance_required')):
            with self.assertRaisesRegex(FinanceError,'risk_acceptance_required'):
                reserve_offline(self.store,self.p['ticket'],self.price,self.wire)
        self.assertEqual(self.store.records(),[])

    def test_crash_during_approval_rolls_back_audit_and_status(self):
        with patch.object(self.store,'_audit',side_effect=OSError('synthetic crash')):
            with self.assertRaises(OSError): self.approve()
        self.assertEqual(self.store.status(self.p['ticket'])['status'],'proposed')
        self.assertFalse(any(r[0].startswith('financial_risk_approval_v1:')
            for r in self.store.db.execute('SELECT phase FROM m7_audit')))

    def test_crash_after_approval_commit_cannot_silently_reseal(self):
        with patch.object(self.store,'_checkpoint',side_effect=OSError('synthetic crash')):
            with self.assertRaises(OSError): self.approve()
        self.store.close()
        with self.assertRaises(FinanceError): Milestone7Accounting._open_test(self.home/'durable',self.history,lambda:NOW)

    def test_new_approval_operation_is_never_available_on_production_store(self):
        self.store.offline=False
        with self.assertRaisesRegex(FinanceError,'synthetic_only'): self.approve()
        self.assertEqual(self.store.records(),[])


if __name__ == '__main__': unittest.main()
