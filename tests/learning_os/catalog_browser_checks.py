"""6C focused UAT through actual Edge, actual Hermes and local HTTPS only."""
import argparse
import http.client
import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from learning_os.surface.projection import PROJECT
from learning_os.surface.catalog_session import CatalogSession,CatalogDevelopmentPermit
from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
from learning_os.surface.server import LocalSurface
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from tests.learning_os.domain_integration_fixture import prepared,WRONG,RIGHT

PATHS=None
MEASUREMENTS=[]


class CatalogBrowserTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-m6c-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name);h,self.identity=prepared(self.home/'learning-os.sqlite3',close_attempts=False);h.close()
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,self.peer.target,self.home/'surface.sqlite3');self.addCleanup(self.runtime.close)
        self.permit=CatalogDevelopmentPermit({},self.home);self.s=self.surface=self.coordinator=None;self.checks=[]
        self.addCleanup(self.shutdown);self.launch()

    def launch(self):
        self.s=CatalogSession(self.home/'learning-os.sqlite3',self.home/'surface.sqlite3',self.runtime,self.permit)
        self.surface=LocalSurface(self.s,self.permit).start()
        from tests.learning_os.socket_output_witness import attach
        attach(self.surface)
        self.coordinator=CatalogBrowserCoordinator(self.surface,PATHS,headless=True,driver=PROJECT/'tests/learning_os/exercise_catalog_driver.cjs').start()

    def shutdown(self):
        errors=[]
        for name in ('coordinator','surface','s'):
            resource=getattr(self,name)
            try:
                if resource:resource.close()
            except BaseException as e:errors.append(e)
            setattr(self,name,None)
        if errors:raise ExceptionGroup('catalog_cleanup_failed',errors)

    def cmd(self,action,**args):
        if action=='inspect':args['output_witness']=self.surface._surface_output_witness.snapshot()
        owner=self.coordinator.owner;owner.send(json.dumps({'action':action,**args}))
        transition=action in ('select','pause','start','novel','retrieve') and args.get('choice')!='cancel'
        if transition:
            deadline=time.monotonic()+75
            while self.coordinator.owner is owner and not self.coordinator.failures and time.monotonic()<deadline:
                # Never consume an acknowledgment from the coordinator. Only
                # inspect a terminal failed driver outside an owned transition.
                if owner.child.poll() not in (None,0) and not self.coordinator.transitioning.is_set():
                    try:owner.wait_event('checked',.1)
                    except RuntimeError as error:
                        self.evidence={'browser_protocol':getattr(error,'diagnostics',{}),
                                       'driver_exit':owner.child.returncode}
                        self.fail('owned_browser_driver_failed_before_transition')
                time.sleep(.05)
            self.assertFalse(self.coordinator.failures,self.coordinator.diagnostics);self.assertIsNot(self.coordinator.owner,owner)
            self.assertTrue(owner.closed);self.assertEqual(owner.evidence['remaining_pids'],[]);self.assertTrue(owner.evidence['handles_released'])
            self.checks+=['previous_context_destroyed','descendants_joined','handles_released','new_context_opened'];return
        reply=owner.wait_event('checked',60);self.checks+=reply['checks']

    def http(self,path,headers,method='GET',body=None):
        conn=http.client.HTTPConnection('127.0.0.1',self.surface.server.server_port,timeout=10)
        try:
            conn.request(method,path,body=body,headers=headers);r=conn.getresponse();return r.status,r.read()
        finally:conn.close()

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})

    def test_A_cards_and_domain_forms(self):
        self.cmd('cards');self.cmd('select',exercise='ponder-item-1');self.cmd('view',domain='p',phase='Input')
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('view',domain='a',phase='Input');self.cmd('inspect')
        self.assertEqual(self.peer.calls,[])

    def test_B_save_pause_switch_resume_and_restart(self):
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('start')
        self.cmd('fill',data={'production':'A_DRAFT_SENTINEL','values':{}})
        self.cmd('select',exercise='ponder-item-1',choice='save');self.cmd('view',domain='p',absent='A_DRAFT_SENTINEL')
        self.cmd('start');self.cmd('save',data={'production':'P_DRAFT_SENTINEL','values':{}})
        self.cmd('pause');self.cmd('inspect',absent='P_DRAFT_SENTINEL')
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('view',domain='a',production='A_DRAFT_SENTINEL',absent='P_DRAFT_SENTINEL')
        before=self.s.harness.attempts('a');self.shutdown();self.launch();self.cmd('view',domain='a',production='A_DRAFT_SENTINEL')
        self.assertTrue(self.s.harness.attempts('a')==before);self.assertTrue(self.s.harness.answer_exposed('a'));self.assertFalse(self.s.harness.answer_exposed('p'))
        self.assertEqual(self.peer.calls,[])

    def test_C_cancel_and_discard_only_unsaved_input(self):
        self.cmd('select',exercise='ponder-item-1');self.cmd('start')
        self.cmd('save',data={'production':'CONFIRMED','values':{}});self.cmd('fill',data={'production':'LOCAL_ONLY','values':{}})
        self.cmd('select',exercise='kiselev-p25-addition',choice='cancel');self.cmd('view',domain='p',production='LOCAL_ONLY')
        self.cmd('select',exercise='kiselev-p25-addition',choice='discard');self.cmd('select',exercise='ponder-item-1')
        self.cmd('view',domain='p',production='CONFIRMED',absent='LOCAL_ONLY');self.assertEqual(self.peer.calls,[])

    def test_D_old_capabilities_popups_and_source_urls_denied(self):
        self.cmd('select',exercise='ponder-item-1');self.cmd('popup')
        old={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.assertEqual(self.http('/api/session/source',old)[0],200)
        self.cmd('select',exercise='kiselev-p25-addition')
        for route in ('/api/session/source','/api/session/progress','/api/catalog'):
            self.assertEqual(self.http(route,old)[0],403)
        self.cmd('start');self.cmd('inspect')
        self.assertEqual(self.s.harness.attempts('p'),[])

    def test_E_real_hermes_hint_switch_retry_keeps_assistance(self):
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('start');self.cmd('submit',data=WRONG,status='Instrução aceita')
        initial=self.s.harness.state('a')['current_attempt']
        self.cmd('select',exercise='ponder-item-1');self.cmd('inspect')
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('view',domain='a',phase='Intervene')
        self.cmd('continue');self.cmd('submit',data=RIGHT);self.cmd('finish');self.cmd('inspect')
        self.assertEqual(self.s.harness.attempts('a')[-1]['parent_id'],initial)
        self.assertEqual(self.s.harness.state('a')['slots'],{});self.assertEqual(len(self.peer.calls),2)
        self.cmd('select',exercise='ponder-item-1');self.cmd('select',exercise='kiselev-p25-addition')
        self.assertTrue(self.s.progress()['stopped']);self.assertEqual(self.s.progress()['operations'],[])

    def test_F_refresh_incomplete_without_artificial_attempt(self):
        self.cmd('select',exercise='ponder-item-1');self.cmd('start');self.cmd('submit',data={'production':'pending','values':{}},status='incompleta')
        before=self.s.harness.attempts('p');self.cmd('reload');self.cmd('pause');self.cmd('select',exercise='ponder-item-1')
        self.assertTrue(self.s.harness.attempts('p')==before);self.cmd('inspect');self.assertEqual(self.peer.calls,[])

    def test_G_delayed_generation_blocks_switch_until_reconciled(self):
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('start')
        self.peer.responses=[{'headers_delay':1.5}]
        identity=self.s.catalog()['request_id']
        headers={'Origin':self.surface.url.split('/#')[0],'X-Learning-OS-Session':self.surface.capability,
                 'X-Learning-OS-Owned-View':self.surface.owner_token,'X-Learning-OS-Request':identity}
        self.cmd('begin_submit',data=WRONG);self.assertTrue(self.peer.started.wait(20));self.cmd('pending')
        self.assertEqual(self.http('/api/catalog/pause',headers,'POST','')[0],400)
        self.assertEqual(self.http('/',headers)[0],200) # static shell must boot reconciliation during work
        self.cmd('reload_processing')
        self.cmd('view',domain='a',phase='Intervene');self.cmd('pause');self.assertEqual(len(self.peer.calls),1)

    def test_H_uncertain_closure_blocks_then_restart_recovers_catalog(self):
        self.cmd('select',exercise='ponder-item-1');self.cmd('uncertain')
        owner=self.coordinator.owner;owner.send(json.dumps({'action':'select','exercise':'kiselev-p25-addition'}))
        deadline=time.monotonic()+25
        while not self.coordinator.failures and time.monotonic()<deadline:time.sleep(.05)
        self.assertEqual(self.coordinator.failures,['browser_closure_failed']);self.assertFalse(self.s.admission_open)
        self.assertEqual(self.s.harness.attempts('p'),[]);self.assertEqual(self.s.harness.attempts('a'),[])
        self.assertEqual(self.s.harness.state('p')['phase'],'Input')
        self.shutdown();self.launch();self.assertIsNone(self.s.active_id);self.cmd('cards')
        self.cmd('select',exercise='ponder-item-1');self.cmd('view',domain='p',phase='Input')
        self.assertEqual(self.peer.calls,[])

    def test_I_duplicate_click_and_lost_navigation_response(self):
        self.cmd('select',exercise='ponder-item-1',duplicate=True)
        self.assertEqual(self.s.navigation.execute("SELECT count(*) FROM navigation_requests WHERE status='done'").fetchone()[0],1)
        self.cmd('select',exercise='kiselev-p25-addition',disconnect=True);self.cmd('reload');self.cmd('view',domain='a')
        self.assertEqual(self.s.harness.attempts('p'),[]);self.assertEqual(self.s.harness.attempts('a'),[])
        self.assertEqual(self.peer.calls,[])

    def test_J_failed_mock_keeps_progress_private_and_switchable(self):
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('start')
        self.peer.responses=[(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
        self.cmd('submit',data=WRONG,status='retida');self.cmd('inspect')
        before=self.s.harness.attempts('a');self.cmd('select',exercise='ponder-item-1');self.cmd('select',exercise='kiselev-p25-addition')
        self.assertTrue(self.s.harness.attempts('a')==before);self.assertEqual(self.s.harness.state('a')['hint_level'],'none')
        self.assertEqual(len(self.peer.calls),1);self.assertEqual(self.runtime.ledger.records()[0]['status'],'unresolved')


def main():
    global PATHS
    p=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):p.add_argument('--'+name,required=True,type=Path)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path);PATHS=p.parse_args()
    suite=unittest.TestSuite(CatalogBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(CatalogBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
            'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
