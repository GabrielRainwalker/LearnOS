import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from learning_os.surface.m7_authorization import build_proposal_binding,prepare_proposal
from learning_os.surface.m7_accounting import Milestone7Accounting
from learning_os.surface.m7_pricing import PricingPolicy,FinanceError
from learning_os.surface.projection import build_request
from learning_os.surface.live_transport import k3_request
from tests.learning_os.m7_finance_fixture import NOW,policy_data,synthetic_history,call_binding,ponder


class AuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-7b-authorization-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name);self.h=ponder(self.home/'synthetic.db');self.addCleanup(self.h.close)
        self.policy=PricingPolicy(policy_data())
        self.fp=call_binding(self.policy)['fingerprints']
        self.request=k3_request(build_request(self.h,'p'),lambda tools:tools);self.request['max_completion_tokens']=1024
        self.action='crystallography_v1@1/hint:H2'

    def wire(self):return json.dumps(self.request,ensure_ascii=False,separators=(',',':')).encode()

    def binding(self,**changes):
        args={'harness':self.h,'session_id':'p','request_id':'call','request':self.request,'wire':self.wire(),
            'instruction_id':self.action,'policy':self.policy,'fingerprints':self.fp,'now':NOW}
        args.update(changes);return build_proposal_binding(**args)

    def test_exact_session_exercise_source_action_and_wire_are_bound(self):
        bound=self.binding()
        self.assertTrue(bound['exercise_id'].startswith('ponder-item-1@'))
        self.assertTrue(bound['source_version'].startswith('1:'))
        self.assertEqual(bound['domain_id'],'crystallography_v1')
        self.assertEqual(bound['wire_sha256'],hashlib.sha256(self.wire()).hexdigest())
        self.assertEqual(bound['instruction_id'],self.action)
        self.assertEqual(bound['expires_at'],NOW+300)

    def test_model_authored_state_or_dictionary_cannot_become_authority(self):
        with self.assertRaises(FinanceError):self.binding(harness={'mastered':True})
        public=json.loads(self.request['messages'][1]['content']);public['phase']='Intervene'
        self.request['messages'][1]['content']=json.dumps(public)
        with self.assertRaises(FinanceError):self.binding()

    def test_unauthorized_instruction_and_extra_fields_are_refused(self):
        for action in ('invented','integer_addition_v1@1/hint:H1','crystallography_v1@1/retry'):
            with self.assertRaises(FinanceError):self.binding(instruction_id=action)
        self.request['mastered']=True
        with self.assertRaises(FinanceError):self.binding()

    def test_higher_reasoning_stream_extra_tools_and_limits_are_refused(self):
        original=copy.deepcopy(self.request)
        for changes in ({'reasoning_effort':'high'},{'stream':True},{'max_completion_tokens':2048},
                {'model':'other'},{'tools':self.request['tools']*2}):
            self.request={**copy.deepcopy(original),**changes}
            with self.assertRaises(FinanceError):self.binding()

    def test_wire_mutation_duplicate_keys_and_mismatched_fingerprints_are_refused(self):
        with self.assertRaises(FinanceError):self.binding(wire=b'{}')
        with self.assertRaises(FinanceError):self.binding(wire=b'{"model":"kimi-k3","model":"other"}')
        with self.assertRaises(FinanceError):self.binding(fingerprints={'application':'a'*64})

    def test_stale_state_after_intervention_is_refused(self):
        from dataclasses import asdict
        from learning_os.surface.instruction_selection import resolve
        turn=resolve({'instruction_id':self.action,'diagnosis':'sem_execucao'},self.request)
        self.h.propose('p','intervention',asdict(turn),request=self.request)
        with self.assertRaises(FinanceError):self.binding()

    def test_proposal_only_never_creates_grant_or_reservation(self):
        history=synthetic_history(self.home/'history')
        store=Milestone7Accounting._create_test(self.home/'durable',history,lambda:NOW)
        try:
            proposal=prepare_proposal(store,self.h,'p','call',self.request,self.wire(),self.action,self.policy,self.fp)
            self.assertEqual(proposal['status'],'proposed');self.assertEqual(store.records(),[])
            with patch('socket.socket',side_effect=AssertionError('network forbidden')):
                with self.assertRaisesRegex(FinanceError,'individual_approval_required'):store.authorize_real(proposal['ticket'],True)
        finally:store.close()

    def test_actual_price_policy_is_incomplete_unreviewed_and_hash_bound(self):
        from learning_os.surface.m7_readiness import observed_policy,financial_configuration
        p=observed_policy()
        self.assertIsNone(p.data['review']);self.assertIsNone(p.data['billing_granularity'])
        self.assertIsNone(p.data['provider_rounding']);self.assertIsNone(p.data['tax_bound'])
        with self.assertRaises(FinanceError):p.validate(p.data['retrieved_at'])
        self.assertEqual(len(financial_configuration()),8)

    def test_production_factory_has_no_study_directory_or_journal_override(self):
        import inspect
        self.assertEqual(list(inspect.signature(Milestone7Accounting.open_durable).parameters),[])
        from learning_os.surface.m7_accounting import test_root
        from learning_os.surface.projection import PROJECT
        for path in (PROJECT/'.learning-os-offline-state',PROJECT/'.learning-os-gate-b'):
            with self.assertRaises(FinanceError):test_root(path)


if __name__=='__main__':unittest.main()
