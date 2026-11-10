"""M7 financial gates around the existing real Hermes + confined HTTPS path.

Only this test composition simulates local approval. The original transport's
synthetic ledger is retained as an additional restriction, never bypassed.
There is no production M7 runtime/forwarder registration in Phase 7B.
"""
import argparse
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from learning_os.surface.m7_pricing import PricingPolicy,FinanceError
from learning_os.surface.m7_accounting import Milestone7Accounting,CONFIRM_OFFLINE
from learning_os.surface.m7_authorization import prepare_proposal
from learning_os.surface.smoke_transport import SmokeRuntime,_OfflineSmokePermit
from learning_os.surface.smoke_authorization import CONFIRMATION
from learning_os.surface.projection import build_request
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.usage import ForwardingError
from tests.learning_os.m7_finance_fixture import NOW,policy_data,call_binding,synthetic_history,ponder
from tests.learning_os.offline_clock import price_clock

RUNTIME=None


class M7RuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-7b-runtime-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name);self.path=self.home/'synthetic.db'
        self.h=ponder(self.path);self.addCleanup(self.h.close)
        self.peer=KimiMock(self.home,smoke=True).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=SmokeRuntime(*RUNTIME,self.home/'transport-synthetic.db',_OfflineSmokePermit(),
            mock=self.peer.target,clock=price_clock,timeout_caps={'headers':3,'body':3})
        self.addCleanup(self.runtime.close)
        self.plan=self.runtime.project_request(build_request(self.h,'p'))
        self.policy=PricingPolicy(policy_data());self.fp=call_binding(self.policy)['fingerprints']
        self.history=synthetic_history(self.home/'history')
        self.financial=Milestone7Accounting._create_test(self.home/'durable',self.history,lambda:NOW)
        self.addCleanup(lambda:self.financial.close());self.proposal=None
        original=self.runtime.forward
        def guarded(body,wire,session_id,request_id,generation=1):
            self.proposal=prepare_proposal(self.financial,self.h,session_id,request_id,body,wire,
                'crystallography_v1@1/hint:H2',self.policy,self.fp)
            p=self.proposal
            self.authorize_financial(p,body,wire)
            try:
                value=original(body,wire,session_id,request_id,generation)
                numeric=json.loads(self.runtime.ledger.records()[0]['usage_json'])
                usage={'prompt_tokens':numeric['input_tokens'],'completion_tokens':numeric['output_tokens'],
                    'prompt_tokens_details':{'cached_tokens':numeric['cached_tokens'],'cache_write_tokens':numeric['cache_write_tokens']}}
                if numeric['reasoning_tokens'] is not None:usage['completion_tokens_details']={'reasoning_tokens':numeric['reasoning_tokens']}
                self.financial.report_usage(p['ticket'],usage,self.policy)
                return value
            except ForwardingError as error:
                self.financial.uncertain(p['ticket'],'provider_timeout' if error.code=='provider_timeout' else 'provider_unavailable')
                raise
        self.runtime.forward=guarded

    def authorize_financial(self,p,body,wire):
        self.financial._approve_offline(p['ticket'],p['binding_hash'],CONFIRM_OFFLINE)
        self.financial._reserve_offline(p['ticket'],p['binding_hash'],self.policy)
        self.financial._consume_offline(p['ticket'],p['binding_hash'])

    def run_action(self):
        self.runtime.arm(self.plan,CONFIRMATION)
        return self.runtime.run(self.path,'p','hint',self.plan)

    def test_actual_hermes_sdk_one_call_bound_proposal_and_conservative_accounting(self):
        self.assertTrue(self.run_action())
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.h.accepted_instruction('p','hint'),self.h.canonical('p','hint','H2'))
        self.assertEqual(self.h.state('p')['slots'],{})
        row=self.financial.records()[0]
        self.assertEqual(row['status'],'unresolved');self.assertEqual(row['reason'],'missing_invoice_evidence')
        self.assertEqual(self.runtime.ledger.records()[0]['status'],'settled')
        self.assertLessEqual(len(self.peer.calls[0]['wire']),2560)
        self.assertEqual(self.peer.calls[0]['body']['max_completion_tokens'],1024)
        self.assertEqual(self.peer.calls[0]['body']['reasoning_effort'],'low')
        with self.assertRaises(FinanceError):self.financial._consume_offline(self.proposal['ticket'],self.proposal['binding_hash'])
        with self.assertRaises(ForwardingError):self.runtime.run(self.path,'p','hint',self.plan)
        self.assertEqual(len(self.peer.calls),1)
        self.evidence={'m7_proposal_consumed_once':True,'usage_not_invoice':True,
            'sdk_body_bytes':len(self.peer.calls[0]['wire']),'real_kimi_calls':0}

    def test_invoice_cap_denial_happens_before_any_worker_credentials_or_network(self):
        with patch.object(self.runtime,'arm',side_effect=AssertionError('must not arm')) as arm:
            with self.assertRaisesRegex(FinanceError,'individual_approval_required'):
                self.financial.authorize_real('not-a-grant',{'proven':True,'hard_limit':0.05})
            arm.assert_not_called()
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.runtime.calls,0)
        self.assertEqual(self.financial.records(),[]);self.assertEqual(self.runtime.ledger.records(),[])

    def test_actual_forwarder_timeout_keeps_ticket_and_reservation_unresolved_on_restart(self):
        self.peer.responses=['timeout']
        with self.assertRaises(ForwardingError):self.run_action()
        self.assertEqual(len(self.peer.calls),1);self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'],'indeterminate')
        p=self.proposal;before=self.financial.records();self.financial.close()
        self.financial=Milestone7Accounting._open_test(self.home/'durable',self.history,lambda:NOW)
        self.assertEqual(self.financial.records(),before)
        self.assertEqual(self.financial.status(p['ticket'])['status'],'uncertain')
        with self.assertRaises(FinanceError):self.financial._consume_offline(p['ticket'],p['binding_hash'])
        self.assertIsNone(self.h.accepted_instruction('p','hint'));self.assertEqual(self.h.state('p')['slots'],{})
        self.assertEqual(len(self.peer.calls),1)


def main():
    global RUNTIME
    cli=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):cli.add_argument('--'+name,required=True)
    cli.add_argument('--test',action='append');cli.add_argument('--report',type=Path)
    args=cli.parse_args();RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    suite=unittest.TestSuite(M7RuntimeTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(M7RuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    if args.report:args.report.write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),'real_kimi_calls':0}),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
