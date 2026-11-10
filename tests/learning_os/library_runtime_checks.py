"""Actual pinned Hermes and HTTPS forwarding for reviewed extended domains."""
import argparse
import json
import unittest
from pathlib import Path

from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.projection import build_request
from tests.learning_os import test_library_session as fixture

PATHS=None
MEASUREMENTS=[]


class LibraryRuntimeTests(unittest.TestCase):
    setUpClass=classmethod(fixture.LibrarySessionTests.setUpClass.__func__)
    spans_for=fixture.LibrarySessionTests.spans_for
    draft=fixture.LibrarySessionTests.draft
    approve=fixture.LibrarySessionTests.approve
    begin=fixture.LibrarySessionTests.begin
    close_source=fixture.LibrarySessionTests.close_source

    def setUp(self):
        fixture.LibrarySessionTests.setUp(self)
        self.peer=KimiMock(self.temp.name).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,
            self.peer.target,Path(self.temp.name)/'surface.sqlite3')
        self.addCleanup(self.runtime.close)
        self.calls=0

    def run_domain(self,domain,production,values):
        sid,key=self.begin(domain);self.close_source(sid)
        self.h.submit(sid,'initial',json.dumps({'production':production,'values':values}))
        request=self.runtime.project_request(build_request(self.h,sid,learner_production=production))
        self.runtime.run(Path(self.temp.name)/'learning-os.sqlite3',sid,'h1',request)
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.h.accepted_instruction(sid,'h1'),self.h.canonical(sid,'hint','H1'))
        self.assertEqual(self.h.state(sid)['hint_level'],'H1');self.assertEqual(self.h.state(sid)['slots'],{})
        self.assertEqual(self.runtime.last_envelope['guard_events'],[])
        body=self.peer.calls[0]['body'];wire=self.peer.calls[0]['wire'].decode()
        self.assertEqual(body['reasoning_effort'],'low');self.assertIs(body['stream'],False)
        self.assertEqual(len(body['tools']),1)
        for private in ('SOLUTION','READING','EXERCISE','domain_spec','source_path','translation_text','reference_code','tolerance'):
            self.assertNotIn(private,wire)
        self.evidence={'actual_hermes_extended_https':True,'domain':domain,'requests':1,
            'model_input_isolation':'passed','learner_code_execution':False,'mastery_unchanged':True,
            'wire_bytes':len(self.peer.calls[0]['wire'])}

    def test_reviewed_addition_h1_actual_loop(self):
        self.run_domain('integer_addition_v2','3 + 8 = 10',{'total':'10'})

    def test_reviewed_physics_h1_actual_loop(self):
        self.run_domain('uniform_motion_v1','distance = 3 * 4 = 13 m',{'distance_m':'13'})

    def test_reviewed_trace_h1_actual_loop_without_execution(self):
        self.run_domain('python_trace_v1','Minha previsão: 5, 8',{'trace':'5,8'})

    def test_unoffered_hint_is_withheld_not_replaced_by_h1(self):
        from learning_os.surface.usage import ForwardingError
        sid,_=self.begin();self.close_source(sid)
        production='3+8=10';self.h.submit(sid,'initial',json.dumps({'production':production,'values':{'total':'10'}}))
        def invalid(body):
            response=self.peer.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({
                'instruction_id':'integer_addition_v2@2/hint:H2','diagnosis':'sem_execucao'})
            return 200,response
        self.peer.responses=[invalid]
        request=self.runtime.project_request(build_request(self.h,sid,learner_production=production))
        with self.assertRaises(ForwardingError):self.runtime.run(Path(self.temp.name)/'learning-os.sqlite3',sid,'h1',request)
        self.assertEqual(len(self.peer.calls),1);self.assertIsNone(self.h.accepted_instruction(sid,'h1'))
        self.assertEqual(self.h.state(sid)['hint_level'],'none');self.assertEqual(self.h.state(sid)['slots'],{})
        self.assertEqual(len(self.runtime.ledger.records()),1)

    def tearDown(self):
        MEASUREMENTS.append({'scenario':self._testMethodName,'mock_requests':len(self.peer.calls),
            'evidence':getattr(self,'evidence',{})})


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):parser.add_argument('--'+name,required=True,type=Path)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args()
    suite=unittest.TestSuite(LibraryRuntimeTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(LibraryRuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
            'scenarios':MEASUREMENTS,'real_kimi_calls':0,'real_profile_access':False}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
