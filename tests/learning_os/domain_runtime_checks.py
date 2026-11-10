"""v4 backend integration only: installed AIAgent, exact gate, local HTTPS.

No learner-facing v4 constructor or activation permit is introduced. These tests
invoke the existing trusted runtime API after the harness captures learner work.
"""
import argparse
import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from learning_os.harness.policy import Harness
from learning_os.surface.projection import build_request, PIN, PROJECT
from learning_os.surface.session import isolated_env
from learning_os.surface.usage import ForwardingError
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.model_gate import UNSAFE
from tests.learning_os.domain_integration_fixture import prepared, failed, RIGHT
from tests.learning_os.test_harness import FIXTURE

RUNTIME = None


class DomainRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-domain-runtime-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name);self.path=self.home/'core.db'
        self.h,self.identity=prepared(self.path);self.addCleanup(lambda:self.h.close())
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(*RUNTIME,self.peer.target,self.home/'synthetic-accounting.db')
        self.addCleanup(self.runtime.close)

    def run_action(self,sid,identity,production=''):
        request=self.runtime.project_request(build_request(self.h,sid,learner_production=production))
        self.runtime.run(self.path,sid,identity,request)
        return self.h.accepted_instruction(sid,identity)

    def probe(self,sid,case):
        request=self.runtime.project_request(build_request(self.h,sid))
        with tempfile.TemporaryDirectory(prefix='learning-os-domain-probe-') as home, self.runtime.gate(request,sid,'probe') as gate:
            payload={'database':str(self.path),'session_id':sid,'request_id':'probe','request':request,
                     'gate_url':gate.url,'gate_port':gate.server.server_port,'admission':gate.token,'home':home,
                     'mode':'kimi_mock','stream':False,'probe':case}
            child=self.runtime.invoke_worker([str(RUNTIME[1]),'-I','-S','-B','-X','utf8',
                str(PROJECT/'tests/learning_os/surface_probe_worker.py'),str(RUNTIME[0]),str(RUNTIME[2]),str(PROJECT),home],
                input=json.dumps(payload),capture_output=True,encoding='utf-8',env=isolated_env(home),cwd=home,timeout=45)
            self.assertEqual(child.returncode,0)
            return json.loads(child.stdout),len(gate.calls),gate.denials

    def test_both_domains_use_actual_hermes_gate_and_canonical_retry(self):
        # Two requests per mock instance's Tier-0 window; no retries.
        data=failed(self.h,'p')
        self.assertEqual(self.run_action('p','hint-p',data['production']),self.h.canonical('p','hint','H2'))
        self.assertEqual(self.run_action('p','retry-p'),self.h.canonical('p','retry','H2'))
        result=self.h.submit('p','corrected',json.dumps(FIXTURE['correction']))
        self.assertEqual(result['status'],'correct');self.assertFalse(result['eligible'])
        self.assertEqual(len(self.peer.calls),2)
        self.assertTrue(self.runtime.last_envelope['private_unsafe_seen'])
        self.assertEqual(self.runtime.last_envelope['guard_events'],[])

    def test_arithmetic_h1_retry_restart_and_exposure_preserved(self):
        data=failed(self.h,'a')
        self.assertEqual(self.run_action('a','hint-a',data['production']),self.h.canonical('a','hint','H1'))
        before=self.h.attempts('a');self.h.close();self.h=Harness(self.path)
        self.assertTrue(self.h.attempts('a')==before)
        self.assertEqual(self.run_action('a','retry-a'),self.h.canonical('a','retry','H1'))
        result=self.h.submit('a','corrected',json.dumps(RIGHT))
        self.assertEqual(result['status'],'correct');self.assertFalse(result['eligible'])
        summary=self.h.complete_summary('a')
        self.assertTrue(summary['prior_answer_exposure'])
        self.assertEqual(summary['result'],'assisted_correction')
        self.assertEqual(self.h.state('a')['slots'],{})

    def test_cross_exercise_wire_and_output_isolation(self):
        self.h.save_draft('a','other-draft',{'revision':0,'production':'OTHER_DRAFT_SENTINEL','values':{}})
        self.h.submit('a','other-work',json.dumps({'production':'OTHER_PRODUCTION_SENTINEL','values':{}}))
        data=failed(self.h,'p');self.run_action('p','hint-p',data['production'])
        body=self.peer.calls[0]['body'];wire=json.dumps(body,ensure_ascii=False)
        for text in ['OTHER_DRAFT_SENTINEL','OTHER_PRODUCTION_SENTINEL','total_matches',
                     'There were','small box','source_evidence','tolerance','43.36',UNSAFE]:
            self.assertNotIn(text,wire)
        self.assertTrue(self.peer.calls[0]['authorization_ok']);self.assertFalse(self.peer.calls[0]['admission_forwarded'])
        self.assertLessEqual(len(self.peer.calls[0]['wire']),4096)
        self.assertNotIn(UNSAFE,json.dumps(self.h.complete_summary('p')))
        self.assertNotIn(UNSAFE,self.h.accepted_instruction('p','hint-p'))
        self.assertEqual(self.runtime.last_envelope['guard_events'],[])

    def test_other_domain_response_is_withheld_without_accepted_action(self):
        def other(body):
            response=self.peer.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps(
                {'instruction_id':'crystallography_v1@1/hint:H1','diagnosis':'sem_execucao'})
            return 200,response
        self.peer.responses=[other];data=failed(self.h,'a')
        with self.assertRaises(ForwardingError) as error:self.run_action('a','denied',data['production'])
        self.assertEqual(error.exception.code,'invalid_provider_response')
        self.assertIsNone(self.h.accepted_instruction('a','denied'))
        self.assertEqual(self.h.state('a')['hint_level'],'none');self.assertEqual(len(self.peer.calls),1)

    def test_stale_binding_fails_before_network(self):
        data=failed(self.h,'a')
        request=self.runtime.project_request(build_request(self.h,'a',learner_production=data['production']))
        public=json.loads(request['messages'][1]['content']);public['binding']='0'*64
        request['messages'][1]['content']=json.dumps(public)
        with self.assertRaises(ValueError):self.runtime.run(self.path,'a','stale',request)
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.runtime.calls,0)
        self.assertEqual(self.runtime.ledger.records(),[])

    def test_request_history_api_content_and_callbacks_are_never_forwarded(self):
        # Actual Hermes builds its own context and tool callbacks; the hook must
        # fully replace that assembly with exactly the admitted active request.
        failed(self.h,'a');result,calls,denials=self.probe('a','domain_dirty_context')
        self.assertTrue(result['accepted']);self.assertEqual(calls,1);self.assertEqual(denials,0)
        self.assertTrue(result['private_unsafe_seen'])
        wire=json.dumps(self.peer.calls[0]['body'])
        for text in (UNSAFE,'SOURCE_SENTINEL','GOLD_SENTINEL'):
            self.assertNotIn(text,wire)
        self.assertEqual(len(self.peer.calls[0]['body']['messages']),3)
        self.assertEqual(self.peer.calls[0]['body']['messages'][2]['content'],'continue')
        for channel in ('tool_complete','reasoning'):
            self.assertIn(channel,result['private_channels'])

    def test_removed_request_middleware_cannot_forward_other_context(self):
        failed(self.h,'p');result,calls,denials=self.probe('p','request_removed')
        self.assertFalse(result['accepted']);self.assertEqual(calls,0);self.assertEqual(self.peer.calls,[])

    def test_auxiliary_paths_still_fail_closed_for_v4(self):
        failed(self.h,'a');result,calls,denials=self.probe('a','auxiliary_paths')
        self.assertEqual(calls,0);self.assertEqual(self.peer.calls,[])
        self.assertTrue(all(v!='unexpected_success' for v in result['outcomes'].values()))

    def test_consumed_operation_cannot_redispatch_after_restart(self):
        data=failed(self.h,'a');self.run_action('a','one-use',data['production'])
        self.h.close();self.h=Harness(self.path)
        with self.assertRaises(ValueError):self.run_action('a','one-use')
        self.assertEqual(len(self.peer.calls),1);self.assertEqual(len(self.runtime.ledger.records()),1)

    def test_mock_error_does_not_leak_or_retry_or_corrupt_other_exercise(self):
        self.peer.responses=[(503,{'error':{'message':UNSAFE}})]
        data=failed(self.h,'a');before=self.h.attempts('p')
        with self.assertRaises(ForwardingError) as error:self.run_action('a','failure',data['production'])
        self.assertEqual(error.exception.code,'provider_unavailable')
        self.assertEqual(len(self.peer.calls),1);self.assertTrue(self.h.attempts('p')==before)
        self.assertIsNone(self.h.accepted_instruction('a','failure'))
        self.assertEqual(self.runtime.ledger.records()[0]['status'],'unresolved')
        self.assertNotIn(UNSAFE,json.dumps(self.runtime.last_forwarder))


def main():
    global RUNTIME
    parser=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):parser.add_argument('--'+name,required=True)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path)
    args=parser.parse_args();RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    commit=subprocess.run(['git','-C',args.hermes_source,'rev-parse','HEAD'],capture_output=True,text=True,check=True).stdout.strip()
    if commit!=PIN:raise SystemExit('installed_runtime_mismatch')
    suite=unittest.TestSuite(DomainRuntimeTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(DomainRuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    if args.report:args.report.write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),
        'errors':len(result.errors),'skips':len(result.skipped),'hermes_commit':commit,'real_kimi_calls':0})+'\n')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
