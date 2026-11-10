"""Owned approval -> source closure -> actual Hermes on new verified practice."""
import argparse
import json
import unittest
from pathlib import Path
from tests.learning_os import test_library_session as fixture
from tests.learning_os import workspace_browser_checks as workspace
from tests.learning_os import catalog_browser_checks as prior
from tests.learning_os import library_intake_browser_checks as private
from learning_os.ingestion import derived_practice,library
from learning_os.ingestion.catalog import close_review
from learning_os.surface.derived_review import DerivedReview
from learning_os.surface.browser_owner import BrowserOwner
from learning_os.surface.private_browser import PrivateOwnerJournal
from learning_os.surface.server import LocalSurface,_AcceptancePermit
from learning_os.surface.projection import PROJECT
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.catalog_session import CatalogDevelopmentPermit

PATHS=None
MEASUREMENTS=[]


class DerivedBrowserTests(unittest.TestCase):
    state_prefix='learning-os-m6c-derived-browser-'
    setUpClass=classmethod(fixture.LibrarySessionTests.setUpClass.__func__)
    setup_fixture=fixture.LibrarySessionTests.setUp
    spans_for=fixture.LibrarySessionTests.spans_for
    draft=fixture.LibrarySessionTests.draft
    approve=fixture.LibrarySessionTests.approve
    begin=fixture.LibrarySessionTests.begin
    private_shutdown=private.LibraryIntakeBrowserTests.private_shutdown
    private_close_verified=private.LibraryIntakeBrowserTests.private_close_verified
    stale_denied=private.LibraryIntakeBrowserTests.stale_denied
    cmd=workspace.WorkspaceBrowserTests.cmd
    http=prior.CatalogBrowserTests.http
    launch=workspace.WorkspaceBrowserTests.launch
    shutdown=prior.CatalogBrowserTests.shutdown

    def setUp(self):
        self.setup_fixture();self.home=Path(self.temp.name);workspace.PATHS=PATHS;prior.PATHS=PATHS
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,
            self.peer.target,self.home/'surface.sqlite3');self.addCleanup(self.runtime.close)
        self.permit=CatalogDevelopmentPermit({},self.home,workspace=True)
        self.s=self.surface=self.coordinator=None;self.checks=[];self.addCleanup(self.shutdown)
        self.actor=self.private_surface=self.owner=self.owner_journal=None;self.addCleanup(self.private_shutdown)

    def prepare(self,domain,parameters,question):
        _,parent=self.begin(domain,logical='original-reference')
        library.private_view(self.h._store,parent,'answer_page','original-page-exposure')
        key=derived_practice.draft(self.h._store,parent,'new-practice',parameters,'fluente')
        self.actor=DerivedReview(self.home/'learning-os.sqlite3',self.runtime,key)
        self.owner_journal=PrivateOwnerJournal(self.actor,self.home/'surface.sqlite3')
        self.private_surface=LocalSurface(self.actor,_AcceptancePermit()).start();self.owner_journal.opening()
        self.owner=BrowserOwner(PATHS.browser_node,PATHS.browser_node_modules,PATHS.browser_executable,
            self.private_surface.url,self.private_surface.owner_token,headless=True,
            _driver=PROJECT/'tests/learning_os/source_intake_driver.cjs',_extra={'derivedQuestionPart':question})
        self.owner_journal.opened(self.owner);self.owner.send(json.dumps({'action':'derived_review'}))
        self.checks+=self.owner.wait_event('checked',30)['checks'];self.stale_denied()
        with self.assertRaises(ValueError):self.h.begin_library('new',key)
        proof=self.private_close_verified();close_review(self.h._store,key,proof);self.h.begin_library('new',key)
        self.assertTrue(self.h.answer_exposed('original-reference'));self.assertFalse(self.h.answer_exposed('new'))
        self.launch();self.cmd('select',exercise='new-practice',entry='practice');self.cmd('start')

    def test_independent_generated_addition_preserves_reference_exposure_and_draft_restart(self):
        self.prepare('integer_addition_v2',{'operands':[4,9]},'4 e 9')
        self.cmd('save',data={'production':'DERIVED_DRAFT','values':{'total':'13'}});before=self.s.harness.attempts('new')
        self.cmd('reload');self.cmd('library_view',field='total',production='DERIVED_DRAFT')
        self.shutdown();self.launch();self.cmd('library_view',field='total',production='DERIVED_DRAFT')
        self.assertEqual(self.s.harness.attempts('new'),before)
        self.cmd('submit',data={'production':'4+9=13','values':{'total':'13'}},status='Verificação numérica aceita')
        self.cmd('library_finish',expected='Sucesso numérico independente');self.cmd('inspect',absent='SOLUTION:')
        self.assertTrue(self.s.harness.answer_exposed('original-reference'));self.assertFalse(self.s.harness.state('new')['mastered'])
        self.assertEqual(set(self.s.harness.state('new')['slots']),{'closed_production'});self.assertEqual(self.peer.calls,[])

    def assisted(self,domain,parameters,question,field,wrong,correct,production,corrected,trace=False):
        self.prepare(domain,parameters,question)
        self.cmd('submit',data={'production':production,'values':{field:wrong}},status='Instrução aceita')
        self.cmd('continue');self.cmd('submit',data={'production':corrected,'values':{field:correct}},
            status='Previsão de traçado verificada' if trace else 'Verificação numérica aceita')
        self.cmd('library_finish',expected='Correção assistida de previsão' if trace else 'Correção assistida',trace=trace)
        self.cmd('inspect',absent='SOLUTION:');self.assertEqual(len(self.peer.calls),1)
        for forbidden in ('SOLUTION:','EXERCISE:','READING:','derived_statement','generator_sha256','source_claim_ids'):
            self.assertNotIn(forbidden,self.peer.calls[0]['wire'].decode())
        self.assertEqual(self.s.harness.state('new')['slots'],{})

    def test_generated_physics_uses_actual_hermes_h1_and_assisted_retry(self):
        self.assisted('uniform_motion_v1',{'speed_m_s':5,'duration_s':6},'5 m/s durante 6 s',
            'distance_m','31','30','distance = 5 * 6 = 31 m','distance = 5 * 6 = 30 m')

    def test_generated_trace_uses_actual_hermes_without_running_code(self):
        self.assisted('python_trace_v1',{'start':4,'increments':[2,1]},'for increment in [2, 1]',
            'trace','6,8','6,7','Minha previsão','Minha previsão corrigida',True)

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for n in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+n,required=True,type=Path)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args()
    suite=unittest.TestSuite(DerivedBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(DerivedBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
