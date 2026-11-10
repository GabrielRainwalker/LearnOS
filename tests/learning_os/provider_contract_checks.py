"""7A real installed AIAgent/SDK, synthetic v4 Ponder, confined HTTPS only."""
import argparse
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.storage import upgrade,upgrade_catalog
from learning_os.surface.smoke_transport import SmokeRuntime,_OfflineSmokePermit
from learning_os.surface.smoke_authorization import CONFIRMATION,BODY_LIMIT,OUTPUT_LIMIT
from learning_os.surface.projection import build_request
from learning_os.surface.usage import ForwardingError
from learning_os.surface.model_gate import UNSAFE
from learning_os.surface.offline_provider import KimiMock
from tests.learning_os.offline_clock import price_clock
from tests.learning_os.test_harness import FIXTURE

RUNTIME=None


class ProviderContractTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-7a-contract-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.h=Harness(self.home/'synthetic-v4.db');self.addCleanup(self.h.close)
        self.h.begin_complete('p');upgrade(self.h._store)
        token=self.h.revoke_source('p','close');self.h.start_closed('p','close',_ClosureProof(token))
        upgrade_catalog(self.h._store)
        self.h.submit('p','initial',json.dumps(FIXTURE['initial']))
        self.peer=KimiMock(self.home,smoke=True).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=SmokeRuntime(*RUNTIME,self.home/'synthetic-journal.db',_OfflineSmokePermit(),
            mock=self.peer.target,clock=price_clock,timeout_caps={'headers':3,'body':3})
        self.addCleanup(self.runtime.close)
        self.plan=self.runtime.project_request(build_request(self.h,'p',learner_production=FIXTURE['initial']['production']))

    def run_action(self):
        self.runtime.arm(self.plan,CONFIRMATION)
        return self.runtime.run(self.home/'synthetic-v4.db','p','hint',self.plan)

    def test_actual_sdk_wire_fits_2560_without_truncation_and_canonical_output(self):
        self.run_action();call=self.peer.calls[0];wire=call['wire'];body=call['body']
        self.assertEqual(len(self.peer.calls),1);self.assertLessEqual(len(wire),BODY_LIMIT)
        self.assertEqual(body,self.plan);self.assertEqual(body,self.runtime.last_calls[0])
        self.assertEqual(body['reasoning_effort'],'low');self.assertEqual(body['max_completion_tokens'],OUTPUT_LIMIT)
        self.assertIs(body['stream'],False);self.assertEqual(body['tool_choice'],'required')
        self.assertEqual(body['model'],'kimi-k3');self.assertEqual(len(body['tools']),1)
        self.assertEqual(call['host'],'api.moonshot.ai');self.assertTrue(call['authorization_ok'] and call['path_ok'])
        self.assertFalse(call['admission_forwarded'])
        self.assertEqual(self.h.accepted_instruction('p','hint'),self.h.canonical('p','hint','H2'))
        self.assertEqual(self.h.state('p')['slots'],{})
        for forbidden in (UNSAFE,'source_evidence','43.36','tolerance','mastery_slots'):
            self.assertNotIn(forbidden,wire.decode())
        self.assertNotIn(UNSAFE,json.dumps(self.runtime.last_forwarder))
        self.evidence={'sdk_wire_bytes':len(wire),'limit':BODY_LIMIT,'output_limit':OUTPUT_LIMIT,
            'exact_plan_match':True,'canonical_accepted':True,'real_kimi_calls':0}

    def test_v4_unauthorized_id_is_accounted_but_never_rendered(self):
        def invalid(body):
            response=self.peer.valid_response(body)
            response['usage'].update(completion_tokens=900,total_tokens=1500)
            response['usage']['completion_tokens_details']['reasoning_tokens']=700
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps(
                {'instruction_id':'integer_addition_v1@1/hint:H1','diagnosis':'sem_execucao'})
            return 200,response
        self.peer.responses=[invalid]
        with self.assertRaises(ForwardingError):self.run_action()
        self.assertEqual(self.runtime.last_forwarder['validation_failure'],'selection_not_authorized')
        self.assertIsNone(self.h.accepted_instruction('p','hint'));self.assertEqual(self.h.state('p')['slots'],{})
        self.assertEqual(self.runtime.ledger.records()[0]['status'],'settled')
        self.assertEqual(len(self.peer.calls),1)

    def test_refusal_with_valid_tool_is_withheld_in_actual_forwarder(self):
        def refusal(body):
            response=self.peer.valid_response(body)
            response['usage'].update(completion_tokens=900,total_tokens=1500)
            response['usage']['completion_tokens_details']['reasoning_tokens']=700
            response['choices'][0]['message']['refusal']='PRIVATE_REFUSAL_SENTINEL'
            return 200,response
        self.peer.responses=[refusal]
        with self.assertRaises(ForwardingError):self.run_action()
        self.assertEqual(self.runtime.last_forwarder['validation_failure'],'refusal')
        self.assertIsNone(self.h.accepted_instruction('p','hint'))
        self.assertEqual(len(self.peer.calls),1)
        self.assertNotIn('PRIVATE_REFUSAL_SENTINEL',json.dumps(self.runtime.last_forwarder))

    def test_budget_is_enforced_before_dispatch_without_truncating(self):
        self.plan['messages'][1]['content']+='X'*BODY_LIMIT
        with self.assertRaises(ForwardingError):self.runtime.arm(self.plan,CONFIRMATION)
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.runtime.ledger.records(),[])

    def test_v4_timeout_restart_cannot_reuse_consumed_synthetic_authority(self):
        self.peer.responses=['timeout']
        with self.assertRaises(ForwardingError):self.run_action()
        self.assertEqual(self.runtime.last_forwarder['stage'],'response_header_wait')
        self.assertEqual(self.runtime.last_forwarder['dispatch_evidence'],'indeterminate')
        self.assertEqual(self.runtime.ledger.records()[0]['status'],'unresolved')
        with self.assertRaises(ForwardingError):self.runtime.run(self.home/'synthetic-v4.db','p','hint',self.plan)
        again=SmokeRuntime(*RUNTIME,self.home/'synthetic-journal.db',_OfflineSmokePermit(),mock=self.peer.target,clock=price_clock)
        try:
            with self.assertRaises(ForwardingError):again.arm(self.plan,CONFIRMATION)
        finally:again.close()
        self.assertEqual(len(self.peer.calls),1);self.assertIsNone(self.h.accepted_instruction('p','hint'))


def main():
    global RUNTIME
    cli=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):cli.add_argument('--'+name,required=True)
    cli.add_argument('--report',type=Path);cli.add_argument('--test',action='append')
    args=cli.parse_args();RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    suite=unittest.TestSuite(ProviderContractTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(ProviderContractTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),'real_kimi_calls':0}
    if args.report:args.report.write_text(json.dumps(report),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
