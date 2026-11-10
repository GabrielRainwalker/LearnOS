"""Actual Edge source comparison, closure and unchanged independent authority."""
import argparse
import http.client
import json
import unittest
from pathlib import Path

from tests.learning_os import test_reviewed_grounding as fixture
from tests.learning_os import library_intake_browser_checks as private
from tests.learning_os import workspace_browser_checks as workspace
from tests.learning_os import catalog_browser_checks as prior
from learning_os.surface.grounding_review import GroundingEditor,GroundingReview
from learning_os.surface.browser_owner import BrowserOwner
from learning_os.surface.private_browser import PrivateOwnerJournal
from learning_os.surface.server import LocalSurface,_AcceptancePermit
from learning_os.surface.projection import PROJECT
from learning_os.ingestion import grounding
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.catalog_session import CatalogDevelopmentPermit

PATHS=None
MEASUREMENTS=[]


class GroundingBrowserTests(unittest.TestCase):
    state_prefix='learning-os-m6c-grounding-browser-'
    setUpClass=classmethod(fixture.ReviewedGroundingTests.setUpClass.__func__)
    setup_fixture=fixture.ReviewedGroundingTests.setUp
    private_close_verified=private.LibraryIntakeBrowserTests.private_close_verified
    private_shutdown=private.LibraryIntakeBrowserTests.private_shutdown
    stale_denied=private.LibraryIntakeBrowserTests.stale_denied
    cmd=workspace.WorkspaceBrowserTests.cmd
    http=prior.CatalogBrowserTests.http
    launch=workspace.WorkspaceBrowserTests.launch
    shutdown=prior.CatalogBrowserTests.shutdown

    def setUp(self):
        self.setup_fixture();self.home=self.root;workspace.PATHS=PATHS;prior.PATHS=PATHS
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,
            self.peer.target,self.home/'surface.sqlite3');self.addCleanup(self.runtime.close)
        self.permit=CatalogDevelopmentPermit({},self.home,workspace=True)
        self.s=self.surface=self.coordinator=None;self.checks=[];self.addCleanup(self.shutdown)
        self.actor=self.private_surface=self.owner=self.owner_journal=None;self.addCleanup(self.private_shutdown)

    def private_launch(self,actor):
        self.actor=actor;self.owner_journal=PrivateOwnerJournal(actor,self.home/'surface.sqlite3')
        self.private_surface=LocalSurface(actor,_AcceptancePermit()).start();self.owner_journal.opening()
        self.owner=BrowserOwner(PATHS.browser_node,PATHS.browser_node_modules,PATHS.browser_executable,
            self.private_surface.url,self.private_surface.owner_token,headless=True,
            _driver=PROJECT/'tests/learning_os/source_intake_driver.cjs',
            _extra={'annotationSpans':[spans['reading'][0] for spans in self.spans]})
        self.owner_journal.opened(self.owner)

    def private_command(self,action,**options):
        self.owner.send(json.dumps({'action':action,**options}));self.checks+=self.owner.wait_event('checked',30)['checks']

    def annotate(self,independent):
        self.private_launch(GroundingEditor(self.home/'learning-os.sqlite3',self.runtime,self.keys[0]))
        self.private_command('grounding_edit',independent=independent);key=self.actor.result
        self.stale_denied();self.private_close_verified()
        expected='common' if independent else 'corroboration_unchecked'
        self.private_launch(GroundingReview(self.home/'learning-os.sqlite3',self.runtime,key))
        self.private_command('grounding_review',expected=expected);self.stale_denied()
        self.assertEqual(grounding.reading(self.h._store,self.keys[0]),[])
        proof=self.private_close_verified();grounding.close_review(self.h._store,key,proof)
        return expected

    def test_reviewed_comparison_is_visible_only_before_verified_source_closure(self):
        expected=self.annotate(True);self.launch();self.cmd('select',exercise='motion-0',entry='reading')
        self.cmd('comparison',expected=expected);self.cmd('popup');self.cmd('start');self.cmd('source_layers',closed=True)
        self.cmd('submit',data={'production':'distance = 3 * 4 = 12 m','values':{'distance_m':'12'}},status='Verificação numérica aceita')
        self.cmd('library_finish',expected='Sucesso numérico independente');self.cmd('inspect',absent='PRIVATE SOLUTION')
        self.assertEqual(self.peer.calls,[])
        self.assertEqual(set(self.s.harness.state('motion-0')['slots']),{'closed_production'})

    def test_unknown_lineage_survives_restart_without_common_or_model_generation(self):
        expected=self.annotate(False);self.launch();self.cmd('select',exercise='motion-0',entry='reading')
        self.cmd('comparison',expected=expected);self.shutdown();self.launch()
        self.cmd('comparison',expected=expected);self.cmd('inspect',absent='PRIVATE SOLUTION')
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.s.harness.attempts('motion-0'),[])

    def test_private_admin_route_cannot_reopen_the_source_after_browser_pause(self):
        self.annotate(True);self.launch();self.cmd('select',exercise='motion-0',entry='practice');self.cmd('start')
        before=self.s.harness.attempts('motion-0');self.shutdown()
        count=self.h._store.db.execute('SELECT count(*) FROM answer_exposures').fetchone()[0]
        self.actor=GroundingEditor(self.home/'learning-os.sqlite3',self.runtime,self.keys[0])
        self.private_surface=LocalSurface(self.actor,_AcceptancePermit()).start();surface=self.private_surface
        connection=http.client.HTTPConnection('127.0.0.1',surface.server.server_port,timeout=5)
        try:
            connection.request('GET','/api/session/progress',headers={'Host':f'127.0.0.1:{surface.server.server_port}',
                'X-Learning-OS-Session':surface.capability,'X-Learning-OS-Owned-View':surface.owner_token})
            response=connection.getresponse();body=response.read();self.assertEqual(response.status,503)
            for private in (b'READING:',b'PRIVATE SOLUTION',b'd = v * t'):self.assertNotIn(private,body)
        finally:connection.close()
        self.checks+=['paused_closed_source_admin_denied','no_source_bytes_on_refusal']
        self.assertEqual(self.h.attempts('motion-0'),before)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM answer_exposures').fetchone()[0],count)
        self.assertEqual(self.peer.calls,[])

    def test_reviewed_comparison_never_enters_actual_hermes_h1_requests(self):
        self.annotate(True);self.launch();self.cmd('select',exercise='motion-0',entry='reading');self.cmd('start')
        self.cmd('submit',data={'production':'distance = 3 * 4 = 13 m','values':{'distance_m':'13'}},status='Instrução aceita')
        self.assertEqual(len(self.peer.calls),1)
        self.cmd('continue');self.cmd('submit',data={'production':'distance = 3 * 4 = 12 m','values':{'distance_m':'12'}},status='Verificação numérica aceita')
        self.cmd('library_finish',expected='Correção assistida');self.cmd('inspect',absent='PRIVATE SOLUTION')
        for call in self.peer.calls:
            wire=call['wire'].decode()
            for forbidden in ('READING:','PRIVATE SOLUTION','2*d','reviewed_comparisons','independent original documents'):
                self.assertNotIn(forbidden,wire)
            self.assertEqual(call['body']['reasoning_effort'],'low')
            self.assertIs(call['body']['stream'],False)
        self.checks+=['actual_hermes_request_excludes_comparisons','actual_hermes_low_nonstreaming_preserved']
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.s.harness.state('motion-0')['slots'],{})

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for n in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+n,required=True,type=Path)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args()
    suite=unittest.TestSuite(GroundingBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(GroundingBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
