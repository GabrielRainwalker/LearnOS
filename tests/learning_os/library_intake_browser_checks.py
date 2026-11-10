"""Actual owned Edge: intake -> human review -> source-closed study.

All source pages, approvals, profiles and model transport are synthetic/local.
"""
import argparse
import http.client
import json
import unittest
from pathlib import Path

from tests.learning_os import test_source_library as fixture
from tests.learning_os import workspace_browser_checks as workspace
from tests.learning_os import catalog_browser_checks as prior
from learning_os.surface.library_review import SourceIntake,LibraryReview
from learning_os.surface.server import LocalSurface,_AcceptancePermit
from learning_os.surface.browser_owner import BrowserOwner
from learning_os.surface.private_browser import PrivateOwnerJournal
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.catalog_session import CatalogDevelopmentPermit
from learning_os.surface.projection import PROJECT

PATHS=None
MEASUREMENTS=[]


class LibraryIntakeBrowserTests(unittest.TestCase):
    state_prefix='learning-os-m6c-library-intake-'
    setUpClass=classmethod(fixture.SourceLibraryTests.setUpClass.__func__)
    setUp_fixture=fixture.SourceLibraryTests.setUp
    spans_for=fixture.SourceLibraryTests.spans_for
    cmd=workspace.WorkspaceBrowserTests.cmd
    http=prior.CatalogBrowserTests.http
    launch=workspace.WorkspaceBrowserTests.launch
    shutdown=prior.CatalogBrowserTests.shutdown

    def setUp(self):
        workspace.PATHS=PATHS;prior.PATHS=PATHS;self.setUp_fixture()
        self.home=Path(self.temp.name)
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
            _driver=PROJECT/'tests/learning_os/source_intake_driver.cjs')
        self.owner_journal.opened(self.owner)

    def private_command(self,action):
        self.owner.send(json.dumps({'action':action}));self.checks+=self.owner.wait_event('checked',30)['checks']

    def private_close_verified(self):
        with self.actor.lock:self.actor.revoked=True
        proof=self.owner.close_verified('review-to-reading');self.owner_journal.closed(self.owner)
        self.checks+=['private_context_destroyed','private_handles_released','private_source_revoked']
        self.private_shutdown();return proof

    def private_shutdown(self):
        failures=[]
        for key in ('owner','private_surface','owner_journal','actor'):
            item=getattr(self,key)
            try:
                if item:item.dispose() if key=='owner' else item.close()
            except BaseException as e:failures.append(e)
            finally:setattr(self,key,None)
        if failures:raise BaseExceptionGroup('private_browser_cleanup_failed',failures)

    def stale_denied(self):
        surface=self.private_surface
        conn=http.client.HTTPConnection('127.0.0.1',surface.server.server_port,timeout=5)
        try:
            conn.request('GET','/api/session/progress',headers={'Host':f'127.0.0.1:{surface.server.server_port}',
                'X-Learning-OS-Session':surface.capability,'X-Learning-OS-Owned-View':surface.owner_token})
            response=conn.getresponse();body=response.read();self.assertEqual(response.status,403)
            self.assertNotIn(b'SOLUTION',body);self.checks.append('revoked_private_capability_denied')
        finally:conn.close()

    def test_intake_review_and_closed_session_preserve_answer_exposure(self):
        self.private_launch(SourceIntake(self.home/'learning-os.sqlite3',self.runtime,self.page))
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],1)
        self.private_command('intake');key=self.actor.result;self.stale_denied();self.private_close_verified()
        self.private_launch(LibraryReview(self.home/'learning-os.sqlite3',self.runtime,key))
        self.private_command('review');self.stale_denied()
        with self.assertRaises(ValueError):self.h.begin_library('library',key)
        proof=self.private_close_verified()
        from learning_os.ingestion.catalog import close_review
        close_review(self.h._store,key,proof);self.h.begin_library('library',key)
        self.assertEqual(self.h.attempts('library'),[])
        self.launch();self.cmd('select',exercise='synthetic-example',entry='practice');self.cmd('start')
        self.cmd('library_view',field='total',phase='ClosedAttempt')
        self.cmd('submit',data={'production':'3+8=11','values':{'total':'11'}},status='Verificação numérica aceita')
        self.cmd('library_finish',expected='Acerto numérico com exposição prévia à resposta');self.cmd('inspect',absent='SOLUTION:')
        self.assertEqual(self.s.harness.state('library')['slots'],{});self.assertEqual(self.peer.calls,[])

    def test_refresh_and_uncertain_owner_do_not_erase_private_exposure(self):
        self.private_launch(SourceIntake(self.home/'learning-os.sqlite3',self.runtime,self.page))
        self.private_command('reload')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],1)
        with self.assertRaises(RuntimeError):PrivateOwnerJournal(self.actor,self.home/'surface.sqlite3')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM package_reviews').fetchone()[0],0)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM attempts').fetchone()[0],0)
        self.private_close_verified();self.assertEqual(self.peer.calls,[])

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for n in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+n,required=True,type=Path)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args()
    suite=unittest.TestSuite(LibraryIntakeBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(LibraryIntakeBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
