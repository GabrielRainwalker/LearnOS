"""Owned Edge review/reading/closure and arithmetic workflow; synthetic HTTPS only."""
import argparse
import http.client
import json
import tempfile
import time
import unittest
from pathlib import Path
from learning_os.harness.policy import Harness
from learning_os.ingestion.pdf import process
from learning_os.ingestion.catalog import import_document,private_view,approve,exposed,close_review
from learning_os.surface.catalog_review import CatalogReview
from learning_os.surface.browser_owner import BrowserOwner,SessionBrowserCoordinator
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.server import LocalSurface,_AcceptancePermit
from learning_os.surface.session import SurfaceSession
from learning_os.surface.projection import PROJECT
from tests.learning_os.test_ingestion import SOURCE
from tests.learning_os.ingestion_runtime_checks import WRONG,RIGHT

PATHS=None
MEASUREMENTS=[]
DRIVER=PROJECT/'tests/learning_os/ingestion_browser_driver.cjs'


class IngestionBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.metadata,cls.image=process(SOURCE,PATHS.poppler)

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-ingestion-browser-')
        self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,self.peer.target,self.home/'surface.db')
        self.addCleanup(self.runtime.close)
        h=Harness(self.home/'core.db')
        try:self.identity=import_document(h._store,self.metadata,self.image)
        finally:h.close()
        self.session=self.surface=self.coordinator=self.owner=None
        self.addCleanup(self.shutdown)
        self.checks=[]

    def shutdown(self):
        errors=[]
        for key in ('coordinator','owner','surface','session'):
            resource=getattr(self,key)
            try:
                if resource: resource.dispose() if key=='owner' else resource.close()
            except BaseException as e:errors.append(e)
            finally:setattr(self,key,None)
        if errors:raise ExceptionGroup('ingestion_cleanup_failed',errors)

    def launch(self,review=False):
        if review:
            self.session=CatalogReview(self.home/'core.db',self.runtime,self.identity)
        else:self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True,package_hash=self.identity)
        self.surface=LocalSurface(self.session,_AcceptancePermit()).start()
        extra={'forbidden':self.metadata['text'][472:].splitlines()[0],
               'startupDiagnostic':str(self.home/'browser-startup.json')}
        if review:self.owner=BrowserOwner(PATHS.browser_node,PATHS.browser_node_modules,PATHS.browser_executable,self.surface.url,self.surface.owner_token,headless=True,_driver=DRIVER,_extra=extra)
        else:self.coordinator=SessionBrowserCoordinator(self.surface,PATHS,headless=True,driver=DRIVER,extra=extra).start()

    def approved(self):
        h=Harness(self.home/'core.db')
        try:
            private_view(h._store,self.identity,'answer_page','setup-review')
            approve(h._store,self.identity,self.identity)
            from learning_os.harness.session_lifecycle import _ClosureProof
            close_review(h._store,self.identity,_ClosureProof('review-to-reading'))
        finally:h.close()

    def command(self,action,**data):
        owner=self.owner or self.coordinator.owner
        owner.send(json.dumps({'action':action,**data}))
        if action=='start':
            until=time.monotonic()+75
            while self.coordinator.owner is owner and not self.coordinator.failures and time.monotonic()<until:time.sleep(.05)
            self.assertFalse(self.coordinator.failures,self.coordinator.diagnostics)
            self.assertIsNot(self.coordinator.owner,owner)
            self.assertTrue(owner.evidence['handles_released'])
            self.assertEqual(owner.evidence['remaining_pids'],[])
            self.checks+=['owned_context_destroyed','descendants_reaped','handles_released','capability_rotated']
            return
        try:result=owner.wait_event('checked',60)
        except RuntimeError as e:self.fail(str(getattr(e,'diagnostics',{})))
        self.checks+=result['checks']

    def http(self,path,headers=None):
        connection=http.client.HTTPConnection('127.0.0.1',self.surface.server.server_port,timeout=5)
        try:
            connection.request('GET',path,headers=headers or {})
            response=connection.getresponse();response.read();return response.status
        finally:connection.close()

    def tearDown(self):
        MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'real_provider_requests':0,'mock_generations':len(self.peer.calls)})

    def test_A_statement_only_is_not_answer_exposure(self):
        self.launch(review=True);self.command('review')
        self.assertFalse(exposed(self.session.harness._store,self.identity))
        self.assertEqual(self.http('/api/catalog/answer_page'),403)
        self.assertEqual(self.peer.calls,[])

    def test_B_private_page_solution_approval_and_revocation(self):
        self.launch(review=True);self.command('review');self.command('review_page')
        self.assertTrue(exposed(self.session.harness._store,self.identity))
        self.command('review_solution');self.command('approve')
        old={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.assertEqual(self.http('/api/session/progress',old),403)
        self.assertEqual(self.http('/api/catalog/answer_page',old),403)
        proof=self.owner.close_verified('review-to-reading');self.owner=None
        close_review(self.session.harness._store,self.identity,proof)
        self.shutdown();self.launch();self.command('reading');self.command('start');self.command('closed')
        self.assertEqual(self.session.harness.state(self.session.session_id)['hint_level'],'none')

    def test_C_assisted_session_with_actual_hermes(self):
        self.approved();self.launch();self.command('reading');self.command('popup')
        old={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.command('start');self.command('closed')
        self.assertEqual(self.http('/api/session/source',old),403)
        self.command('submit',data=WRONG);self.command('continue');self.command('submit',data=RIGHT)
        self.command('finish',expected='Correção assistida');self.command('inspect');self.command('back')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_D_success_after_exposure_is_not_independent(self):
        self.approved();self.launch();self.command('start');self.command('submit',data=RIGHT)
        self.command('finish',expected='exposição prévia');self.command('inspect')
        self.assertEqual(self.peer.calls,[])

    def test_E_draft_refresh_restart_incomplete_identity(self):
        self.approved();self.launch();self.command('start')
        self.command('save',data={'production':'pending','values':{}});self.command('reload',production='pending')
        self.shutdown();self.launch();self.command('reload',production='pending')
        self.command('submit',data={'production':'pending','values':{}})
        identity=self.session.harness.state(self.session.session_id)['current_attempt']
        self.command('reload',feedback='incompleta');self.shutdown();self.launch()
        self.assertEqual(self.session.harness.state(self.session.session_id)['current_attempt'],identity)
        self.command('finish',expected='Trabalho incompleto');self.command('inspect')

    def test_F_invalid_id_keeps_output_private(self):
        def invalid(body):
            value=self.peer.valid_response(body)
            value['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':'invented','diagnosis':'sem_execucao'})
            return 200,value
        self.peer.responses=[invalid]
        self.approved();self.launch();self.command('start');self.command('submit',data=WRONG);self.command('inspect')
        self.assertEqual(self.session.snapshot()['hint_level'],'none')
        self.assertEqual(len(self.peer.calls),1)

    def test_G_unsupported_representation_stops_safely(self):
        self.approved();self.launch();self.command('start')
        self.command('submit',data={'production':'14 = 14','values':{'total_matches':'14'}})
        self.command('finish',expected='Lacuna sem intervenção');self.command('inspect')
        self.assertEqual(self.peer.calls,[])

    def test_H_provider_failure_restart_has_no_automatic_retry(self):
        self.peer.responses=[(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
        self.approved();self.launch();self.command('start');self.command('submit',data=WRONG);self.command('inspect')
        self.shutdown();self.launch();self.command('inspect')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.session.snapshot()['hint_level'],'none')


def main():
    global PATHS
    p=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable','poppler'):p.add_argument('--'+name,required=True,type=Path)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path)
    PATHS=p.parse_args()
    suite=unittest.TestSuite(IngestionBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(IngestionBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(x['checks']) for x in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report))
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
