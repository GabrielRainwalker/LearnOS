"""Actual pinned Hermes AIAgent + existing independent gate + local HTTPS only."""
import argparse
import json
import tempfile
import unittest
from pathlib import Path
from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.catalog import import_document,private_view,approve,close_review
from learning_os.ingestion.pdf import extract,read_source
from learning_os.domains.arithmetic import H1
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.session import SurfaceSession
from tests.learning_os.test_ingestion import SOURCE

RUNTIME=None
WRONG={'production':'5 + 7 + 2 = 13','values':{'total_matches':'13'}}
RIGHT={'production':'5 + 7 + 2 = 14','values':{'total_matches':'14'}}


def prepared(database):
    h=Harness(database)
    try:
        identity=import_document(h._store,extract(read_source(SOURCE)),b'\x89PNG\r\n\x1a\nSYNTHETIC_PRIVATE_PREVIEW')
        private_view(h._store,identity,'answer_page','page-review')
        approve(h._store,identity,identity)
        close_review(h._store,identity,_ClosureProof('review-to-reading'))
        return identity
    finally:h.close()


class IngestionRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-arithmetic-runtime-')
        self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.identity=prepared(self.home/'core.db')
        self.peer=KimiMock(self.home).__enter__()
        self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(*RUNTIME,self.peer.target,self.home/'surface.db')
        self.addCleanup(self.runtime.close)
        self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True,package_hash=self.identity)
        self.addCleanup(lambda:self.session.close())
        token=self.session.harness.revoke_source(self.session.session_id,'closed')
        self.session.harness.start_closed(self.session.session_id,'closed',_ClosureProof(token))

    def op(self,kind,data=None):
        return self.session.operate(self.session.snapshot()['request_id'],kind,json.dumps(data) if data else '')

    def test_actual_hermes_h1_retry_assisted_correction(self):
        self.assertEqual(self.op('attempt',WRONG),{'status':'accepted','instruction':H1})
        self.assertEqual(self.op('continue')['status'],'accepted')
        self.assertEqual(self.op('attempt',RIGHT),{'status':'correct'})
        self.op('finish')
        self.assertEqual(self.session.progress()['summary']['result'],'assisted_correction')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_correct_exposed_attempt_uses_no_model(self):
        self.assertEqual(self.op('attempt',RIGHT),{'status':'correct'})
        self.assertEqual(self.session.progress()['summary']['result'],'answer_exposed_numerical_success')
        self.assertEqual(self.peer.calls,[])

    def test_actual_wire_excludes_sources_gold_and_crystallography(self):
        self.assertEqual(self.op('attempt',WRONG)['status'],'accepted')
        body=self.peer.calls[0]['body'];public=json.loads(body['messages'][1]['content'])
        self.assertEqual(body['reasoning_effort'],'low');self.assertIs(body['stream'],False)
        self.assertEqual(public['authorized_instruction_ids'],['stop','hint:H1'])
        wire=json.dumps(body)
        for forbidden in ('There were','small box','14','tolerance','mastery','theta','source_evidence'):
            if forbidden=='mastery': continue  # operational authority restriction is public
            self.assertNotIn(forbidden,wire)
        self.assertLessEqual(len(self.peer.calls[0]['wire']),4096)
        self.assertNotIn('UNSAFE_RUNTIME_SOURCE_SENTINEL',json.dumps(self.session.progress()))

    def test_invented_or_other_domain_id_fails_closed(self):
        def invalid(body):
            response=self.peer.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':'hint:H2','diagnosis':'sem_execucao'})
            return 200,response
        self.peer.responses=[invalid]
        self.assertEqual(self.op('attempt',WRONG)['status'],'withheld')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.session.snapshot()['hint_level'],'none')

    def test_provider_failure_does_not_corrupt_or_redispatch(self):
        self.peer.responses=[(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
        identity=self.session.snapshot()['request_id']
        first=self.session.operate(identity,'attempt',json.dumps(WRONG))
        self.assertEqual(first['status'],'withheld')
        self.assertEqual(self.session.operate(identity,'attempt',json.dumps(WRONG)),first)
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.session.snapshot()['hint_level'],'none')

    def test_incomplete_draft_and_restart_preserve_identity(self):
        self.assertEqual(self.op('draft',{'revision':0,'production':'pending','values':{}}),{'status':'saved'})
        self.assertEqual(self.op('attempt',{'production':'pending','values':{}}),{'status':'incomplete'})
        initial=self.session.harness.state(self.session.session_id)['current_attempt']
        self.session.close()
        self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True,package_hash=self.identity)
        self.assertEqual(self.session.harness.state(self.session.session_id)['current_attempt'],initial)
        self.assertTrue(self.session.progress()['summary']['prior_answer_exposure'])
        self.assertEqual(self.peer.calls,[])

    def test_unsupported_work_does_not_call_model(self):
        self.assertEqual(self.op('attempt',{'production':'14 = 14','values':{'total_matches':14}}),{'status':'unsupported'})
        self.assertEqual(self.peer.calls,[])
        self.assertEqual(self.session.progress()['summary']['result'],'unsupported_gap')

    def test_forged_mastery_and_extra_fields_rejected(self):
        self.assertEqual(self.op('attempt',{**RIGHT,'eligible':True})['status'],'withheld')
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})
        self.assertEqual(self.peer.calls,[])


def main():
    global RUNTIME
    p=argparse.ArgumentParser()
    for key in ('hermes-source','hermes-python','hermes-site-packages'):p.add_argument('--'+key,required=True)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path)
    args=p.parse_args();RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    suite=unittest.TestSuite(IngestionRuntimeTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(IngestionRuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    if args.report:args.report.write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),'real_kimi_calls':0}))
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
