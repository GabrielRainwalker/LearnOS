"""Reviewed arithmetic, physics and trace sessions in real owned Edge/Hermes."""
import argparse
import json
import unittest
from pathlib import Path

from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.catalog_session import CatalogDevelopmentPermit
from tests.learning_os import test_library_session as fixture
from tests.learning_os import workspace_browser_checks as workspace
from tests.learning_os import catalog_browser_checks as prior

PATHS=None
MEASUREMENTS=[]


class LibraryBrowserTests(unittest.TestCase):
    state_prefix='learning-os-m6c-library-browser-'
    setUpClass=classmethod(fixture.LibrarySessionTests.setUpClass.__func__)
    spans_for=fixture.LibrarySessionTests.spans_for
    draft=fixture.LibrarySessionTests.draft
    approve=fixture.LibrarySessionTests.approve
    begin=fixture.LibrarySessionTests.begin
    cmd=workspace.WorkspaceBrowserTests.cmd
    http=prior.CatalogBrowserTests.http
    shutdown=prior.CatalogBrowserTests.shutdown
    launch=workspace.WorkspaceBrowserTests.launch

    def setUp(self):
        workspace.PATHS=PATHS;prior.PATHS=PATHS
        fixture.LibrarySessionTests.setUp(self)
        self.ids={domain:self.begin(domain,logical=domain.replace('_','-'))[0]
                  for domain in ('integer_addition_v2','uniform_motion_v1','python_trace_v1')}
        self.home=Path(self.temp.name)
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,
            self.peer.target,self.home/'surface.sqlite3');self.addCleanup(self.runtime.close)
        self.permit=CatalogDevelopmentPermit({},self.home,workspace=True)
        self.s=self.surface=self.coordinator=None;self.checks=[]
        self.addCleanup(self.shutdown);self.launch()

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})

    def select(self,domain,entry='practice'):
        self.cmd('select',exercise=domain.replace('_','-'),entry=entry)

    def test_independent_arithmetic_and_physics_public_parameters(self):
        self.select('integer_addition_v2');self.cmd('library_view',field='total',phase='Input');self.cmd('start')
        self.cmd('submit',data={'production':'3+8=11','values':{'total':'11'}},status='Verificação numérica aceita')
        self.cmd('library_finish',expected='Sucesso numérico independente');self.cmd('inspect')
        self.select('uniform_motion_v1');self.cmd('library_view',field='distance_m',phase='Input');self.cmd('start')
        self.cmd('library_view',field='distance_m',phase='ClosedAttempt')
        self.cmd('submit',data={'production':'distance = 3 * 4 = 12 m','values':{'distance_m':'12'}},status='Verificação numérica aceita')
        self.cmd('library_finish',expected='Sucesso numérico independente');self.cmd('inspect')
        self.assertEqual(self.peer.calls,[])

    def test_trace_h1_retry_is_assisted_prediction_without_execution(self):
        self.select('python_trace_v1',entry='reading');self.cmd('library_view',field='trace',phase='Input')
        self.cmd('source_layers')
        self.cmd('popup');self.cmd('start');self.cmd('library_view',field='trace',phase='ClosedAttempt')
        self.cmd('source_layers',closed=True)
        self.cmd('submit',data={'production':'Minha previsão','values':{'trace':'5,8'}},status='Instrução aceita')
        self.assertEqual(len(self.peer.calls),1)
        self.cmd('continue');self.cmd('submit',data={'production':'Minha previsão corrigida','values':{'trace':'5,9'}},
            status='Previsão de traçado verificada')
        self.cmd('library_finish',expected='Correção assistida de previsão',trace=True);self.cmd('inspect',absent='SOLUTION:')
        sid=self.ids['python_trace_v1']
        self.assertEqual(self.s.harness.state(sid)['slots'],{});self.assertEqual(len(self.peer.calls),1)

    def test_draft_refresh_switch_and_restart_preserve_domain_and_attempt(self):
        self.select('uniform_motion_v1');self.cmd('start')
        self.cmd('save',data={'production':'PHYSICS_DRAFT','values':{'distance_m':'13'}})
        sid=self.ids['uniform_motion_v1'];before=self.s.harness.attempts(sid)
        self.cmd('reload');self.cmd('library_view',field='distance_m',production='PHYSICS_DRAFT')
        self.select('python_trace_v1');self.cmd('library_view',field='trace',phase='Input')
        self.select('uniform_motion_v1');self.cmd('library_view',field='distance_m',production='PHYSICS_DRAFT')
        self.shutdown();self.launch();self.cmd('library_view',field='distance_m',production='PHYSICS_DRAFT')
        self.assertEqual(self.s.harness.attempts(sid),before);self.assertEqual(self.peer.calls,[])
        self.cmd('inspect',absent='SOLUTION:')


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for n in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+n,required=True,type=Path)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args()
    suite=unittest.TestSuite(LibraryBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(LibraryBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
