import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from learning_os.harness.diagnostic_scope import DiagnosticScope,H1
from learning_os.surface.m7_control import ControlledCall, exception_confirmation, call_confirmation
from learning_os.surface.m7_accounting import Milestone7Accounting
from learning_os.surface.m7_authorization import build_proposal_binding
from learning_os.surface.m7_pricing import PricingPolicy,FinanceError
from learning_os.surface.projection import build_request
from learning_os.surface.live_transport import k3_request
from tests.learning_os.m7_finance_fixture import NOW,policy_data,synthetic_history,call_binding,ponder


class ControlledAuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='learning-os-7b-control-');self.addCleanup(self.tmp.cleanup)
        self.home=Path(self.tmp.name);self.h=ponder(self.home/'learner.db');self.addCleanup(self.h.close)
        self.history=synthetic_history(self.home/'history',unresolved=True)
        self.before=[p.read_bytes() for p in self.history.paths]
        self.now=NOW;self.policy=PricingPolicy(policy_data());self.fp=call_binding(self.policy)['fingerprints']
        self.store=Milestone7Accounting._create_test(self.home/'finance',self.history,lambda:self.now)
        self.addCleanup(self.store.close)
        self.scope=DiagnosticScope.issue(self.h,'p','operation')
        self.request=k3_request(self.scope.project(build_request(self.h,'p')),lambda t:t)
        self.request['max_completion_tokens']=1024
        self.wire=json.dumps(self.request,ensure_ascii=False,separators=(',',':')).encode()
        self.binding=build_proposal_binding(self.h,'p','operation',self.request,self.wire,H1,self.policy,self.fp,NOW,scope=self.scope)
        self.row=self.store.propose(self.binding,self.policy)
        self.call=ControlledCall(self.store,self.row['ticket'],self.h,self.scope,self.request,self.wire,self.policy,lambda:self.fp)

    def approve(self):
        proposal=self.call.exception_proposal('SYNTHETIC REVIEWER')
        self.call.approve_exception(proposal,exception_confirmation(proposal))
        review=self.call.review()
        self.call.approve(call_confirmation(review))

    def test_exception_is_separate_from_individual_approval(self):
        with self.assertRaisesRegex(FinanceError,'prospective_exception_required'):self.call.reserve()
        proposal=self.call.exception_proposal('SYNTHETIC REVIEWER')
        self.call.approve_exception(proposal,exception_confirmation(proposal))
        with self.assertRaisesRegex(FinanceError,'individual_approval_required'):self.call.reserve()
        self.assertEqual(self.store.records(),[])

    def test_carry_hold_without_reconciliation_one_use_and_no_history_mutation(self):
        self.approve();review=self.call.review();self.assertGreater(review['historical_carried_micro_usd'],44070)
        self.call.reserve();self.call.consume()
        with self.assertRaises(FinanceError):self.call.consume()
        self.assertEqual(self.before,[p.read_bytes() for p in self.history.paths])
        self.assertEqual(self.history.rows[0]['status'],'unresolved')

    def test_missing_risk_pricing_or_confirmation_and_stale_prices(self):
        with self.assertRaises(FinanceError):self.call.approve('browser says yes')
        self.now=NOW+86401
        with self.assertRaises(FinanceError):self.call.review()

    def test_expired_or_other_operation_exception_and_replay_denied(self):
        value=self.call.exception_proposal('SYNTHETIC REVIEWER')
        for mutation in ({'proposal_sha256':'a'*64},{'expires_at':NOW-1},{'acknowledges_historical_prohibition':False}):
            bad={**value,**mutation}
            with self.assertRaises(FinanceError):self.call.approve_exception(bad,exception_confirmation(bad))
        self.call.approve_exception(value,exception_confirmation(value))
        with self.assertRaises(FinanceError):self.call.approve_exception(value,exception_confirmation(value))

    def test_changed_wire_and_fingerprints_block_before_reservation(self):
        self.approve();self.call.wire+=b' '
        with self.assertRaises(FinanceError):self.call.reserve()
        self.call.wire=self.wire;self.fp={**self.fp,'application':'f'*64}
        with self.assertRaises(FinanceError):self.call.reserve()
        self.assertEqual(self.store.records(),[])

    def test_expiry_and_cancellation_cannot_reuse_authority(self):
        self.approve();self.store.cancel(self.row['ticket'])
        with self.assertRaises(FinanceError):self.call.reserve()

    def test_restart_preserves_consumed_uncertainty_and_no_replay(self):
        self.approve();self.call.reserve();self.call.consume();self.store.close()
        self.store=Milestone7Accounting._open_test(self.home/'finance',self.history,lambda:self.now)
        self.call.store=self.store
        self.assertEqual(self.store.status(self.row['ticket'])['status'],'uncertain')
        with self.assertRaises(FinanceError):self.call.consume()
        self.assertEqual(len(self.store.records()),1)
        self.store.close()

    def test_limits_unchanged_and_invalid_live_enablement_denied(self):
        self.approve();self.assertLessEqual(self.call.review()['estimated_micro_usd'],50000)
        with self.assertRaises(FinanceError):self.call.enable_real({})

    def test_forwarder_claim_is_durable_and_cannot_be_replayed(self):
        from learning_os.surface.m7_control import claim_forwarder
        self.approve();reservation=self.call.reserve();self.call.consume()
        payload={'journal':str(self.store.path),'m7_ticket':self.row['ticket'],'reservation':reservation,
            'wire':self.wire.decode(),'expected':self.request,'m7_fingerprints':self.fp,
            'm7_history_root':str(self.history.paths[0].parent),'m7_history_review':self.history.review,'offline_price_time':NOW}
        claim_forwarder(payload,mock=True)
        with self.assertRaisesRegex(FinanceError,'ticket_spent_expired_or_mismatched'):claim_forwarder(payload,mock=True)
        self.assertEqual(self.before,[p.read_bytes() for p in self.history.paths])

    def test_new_unknown_obligation_is_not_covered_by_historical_exception(self):
        self.approve();self.call.reserve();self.call.consume();self.store.uncertain(self.row['ticket'],'provider_timeout')
        with self.assertRaises(FinanceError):self.call.reserve()
        self.assertEqual(len(self.store.records()),1)
