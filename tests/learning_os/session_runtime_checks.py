"""Complete-session contracts through installed Hermes and local HTTPS only."""
import argparse
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.session import SurfaceSession
from tests.learning_os.test_harness import FIXTURE,proposal

RUNTIME=None


class CompleteSessionRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-session-runtime-')
        self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.peer=KimiMock(self.home).__enter__()
        self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(*RUNTIME,self.peer.target,self.home/'surface.db')
        self.addCleanup(self.runtime.close)
        self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True)
        self.addCleanup(lambda:self.session.close())
        token=self.session.harness.revoke_source(self.session.session_id,'unit-closed-boundary')
        self.session.harness.start_closed(self.session.session_id,'unit-closed-boundary',_ClosureProof(token))

    def op(self,kind,data=None):
        return self.session.operate(self.session.snapshot()['request_id'],kind,json.dumps(data) if data else '')

    def test_actual_hermes_hint_retry_correction_and_summary(self):
        self.assertEqual(self.op('attempt',FIXTURE['initial'])['instruction'],proposal()['instruction'])
        self.assertEqual(self.op('continue')['status'],'accepted')
        self.assertEqual(self.op('attempt',FIXTURE['correction']),{'status':'correct'})
        self.op('finish')
        self.assertEqual(self.session.progress()['summary']['result'],'assisted_correction')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_independent_numerical_success_has_no_generation(self):
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'two_theta_deg':43.36}}
        self.assertEqual(self.op('attempt',data),{'status':'correct'})
        self.op('finish')
        summary=self.session.progress()['summary']
        self.assertEqual(summary['result'],'independent_numerical_success')
        self.assertFalse(summary['mastery_requirements_met'])
        self.assertEqual(self.peer.calls,[])

    def test_incomplete_and_saved_draft_have_no_generation(self):
        self.op('draft',{'revision':0,'production':'d = pending','values':{'dhkl_nm':'0,2087'}})
        self.assertEqual(self.op('attempt',{'production':'d = pending','values':{'dhkl_nm':.2087}}),{'status':'incomplete'})
        self.assertEqual(self.peer.calls,[])

    def test_invalid_selected_id_is_withheld_without_repair_or_state_change(self):
        def invalid(body):
            response=self.peer.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':'invented','diagnosis':'sem_execucao'})
            return 200,response
        self.peer.responses=[invalid]
        self.assertEqual(self.op('attempt',FIXTURE['initial'])['status'],'withheld')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.session.snapshot()['hint_level'],'none')
        self.assertEqual(self.session.snapshot()['instructions'],['Apresente sua tentativa com fórmulas e conta.'])
        self.assertFalse(self.session.progress()['summary']['mastery_requirements_met'])

    def test_full_literal_or_mastery_fields_cannot_replace_ids(self):
        def forged(body):
            response=self.peer.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({**proposal(),'mastery':True})
            return 200,response
        self.peer.responses=[forged]
        self.assertEqual(self.op('attempt',FIXTURE['initial'])['status'],'withheld')
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_restart_after_hint_keeps_identity_and_assistance(self):
        self.op('attempt',FIXTURE['initial'])
        before=self.session.harness.attempts(self.session.session_id)
        self.session.close()
        self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True)
        self.assertEqual(self.session.harness.attempts(self.session.session_id),before)
        self.assertEqual(self.session.snapshot()['hint_level'],'H2')
        self.assertEqual(len(self.peer.calls),1)
        self.op('continue')
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[-1]['parent_id'],before[0]['id'])

    def test_provider_failure_persists_unresolved_and_does_not_redispatch(self):
        self.peer.responses=[(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
        self.assertEqual(self.op('attempt',FIXTURE['initial'])['status'],'withheld')
        self.assertEqual(len(self.peer.calls),1)
        self.session.close()
        self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True)
        self.assertEqual(self.op('continue')['status'],'withheld')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.runtime.ledger.records()[0]['status'],'unresolved')
        self.assertEqual(self.session.snapshot()['phase'],'Diagnose')

    def test_unsupported_quantities_stop_without_calling_model(self):
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'dhkl_nm':.9}}
        self.assertEqual(self.op('attempt',data),{'status':'unsupported'})
        self.op('finish')
        self.assertEqual(self.session.progress()['summary']['result'],'unsupported_gap')
        self.assertEqual(self.peer.calls,[])

    def test_repeated_gap_does_not_issue_another_hint(self):
        self.op('attempt',FIXTURE['initial']);self.op('continue')
        self.assertEqual(self.op('attempt',FIXTURE['initial']),{'status':'unsupported'})
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.snapshot()['hint_level'],'H2')

    def test_actual_request_is_ids_only_source_free_and_low(self):
        self.op('attempt',FIXTURE['initial'])
        call=self.peer.calls[0]
        body=call['body']
        self.assertEqual(body['reasoning_effort'],'low')
        self.assertIs(body['stream'],False)
        self.assertTrue(call['authorization_ok'])
        self.assertFalse(call['admission_forwarded'])
        self.assertEqual(set(body['tools'][0]['function']['parameters']['properties']),{'instruction_id','diagnosis'})
        private=json.dumps(body['messages'][:2],ensure_ascii=False)
        for item in ('nλ = 2d','dhkl = a/√','0.2087','43.36','source_evidence','mastery_requirements_met','tolerance'):
            self.assertNotIn(item,private)
        self.assertTrue(self.runtime.last_envelope['private_unsafe_seen'])
        self.assertNotIn('UNSAFE_RUNTIME_SOURCE_SENTINEL',json.dumps(self.session.progress()))

    def test_replay_never_calls_hermes_again(self):
        identity=self.session.snapshot()['request_id']
        body=json.dumps(FIXTURE['initial'])
        first=self.session.operate(identity,'attempt',body)
        self.assertEqual(self.session.operate(identity,'attempt',body),first)
        self.assertEqual(len(self.peer.calls),1)

    def test_missing_bound_evidence_prevents_submission_and_generation(self):
        self.session.harness._store.db.execute('DELETE FROM source_links')
        self.assertEqual(self.op('attempt',FIXTURE['initial'])['status'],'withheld')
        self.assertEqual(self.peer.calls,[])
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[0]['production'],'')


def main():
    global RUNTIME
    parser=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):parser.add_argument('--'+name,required=True)
    parser.add_argument('--test',action='append')
    parser.add_argument('--report',type=Path)
    args=parser.parse_args()
    RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    suite=unittest.TestSuite(CompleteSessionRuntimeTests(name) for name in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(CompleteSessionRuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),'real_kimi_calls':0}
    if args.report:args.report.write_text(json.dumps(report),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
