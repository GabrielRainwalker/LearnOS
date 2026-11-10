"""Controlled study in actual Edge; local approval never travels through HTTP."""
import argparse
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from learning_os.surface.projection import PROJECT
from learning_os.surface.controlled_runtime import ControlledRuntime
from learning_os.surface.controlled_browser import ControlledCatalogPermit
from learning_os.surface.controlled_session import execute_approved
from learning_os.surface.catalog_session import CatalogSession
from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
from learning_os.surface.server import LocalSurface
from learning_os.surface.m7_accounting import Milestone7Accounting
from learning_os.surface.m7_control import exception_confirmation,call_confirmation
from learning_os.surface.m7_pricing import PricingPolicy
from learning_os.surface.offline_provider import KimiMock
from tests.learning_os.domain_integration_fixture import prepared
from tests.learning_os.test_harness import FIXTURE
from tests.learning_os.m7_finance_fixture import NOW,policy_data,synthetic_history,call_binding
from tests.learning_os import catalog_browser_checks as prior
from tests.learning_os.controlled_runtime_checks import ControlledRuntimeTests

PATHS=None;MEASUREMENTS=[]


class ControlledBrowserTests(unittest.TestCase):
    def cmd(self,*args,**kwargs):
        try:return prior.CatalogBrowserTests.cmd(self,*args,**kwargs)
        except RuntimeError as error:
            # BrowserOwner already restricts this to event/check/type/stage,
            # never DOM, response bodies, model content or exception messages.
            raise AssertionError(json.dumps(getattr(error,'diagnostics',{}),sort_keys=True)) from error
    http=prior.CatalogBrowserTests.http
    shutdown=prior.CatalogBrowserTests.shutdown

    def setUp(self):
        prior.PATHS=PATHS
        self.tmp=tempfile.TemporaryDirectory(prefix='learning-os-m6c-controlled-');self.addCleanup(self.tmp.cleanup)
        self.finance_tmp=tempfile.TemporaryDirectory(prefix='learning-os-7b-browser-finance-');self.addCleanup(self.finance_tmp.cleanup)
        self.home=Path(self.tmp.name);finance=Path(self.finance_tmp.name)
        h,_=prepared(self.home/'learning-os.sqlite3',close_attempts=False);h.close()
        self.peer=KimiMock(self.home,smoke=True).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.now=NOW;self.history=synthetic_history(finance/'history',unresolved=True)
        self.original=[p.read_bytes() for p in self.history.paths]
        self.store=Milestone7Accounting._create_test(finance/'accounting',self.history,lambda:self.now)
        self.policy=PricingPolicy(policy_data());self.fp=call_binding(self.policy)['fingerprints']
        self.runtime=ControlledRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,self.store,self.policy,lambda:self.fp,mock=self.peer.target,timeout_caps={'headers':3,'body':3})
        self.addCleanup(self.runtime.close)
        self.permit=ControlledCatalogPermit({},self.home,self.runtime)
        self.s=self.surface=self.coordinator=None;self.checks=[];self.worker=None
        self.addCleanup(self.cleanup);self.launch();self.peer.responses=[self.response]

    response=ControlledRuntimeTests.response

    def cleanup(self):
        if self.worker:
            self.worker.join(230)
            if self.worker.is_alive():raise RuntimeError('controlled_operation_not_joined')
        self.shutdown()

    def launch(self):
        self.s=CatalogSession(self.home/'learning-os.sqlite3',self.home/'surface.sqlite3',self.runtime,self.permit)
        self.surface=LocalSurface(self.s,self.permit).start()
        from tests.learning_os.socket_output_witness import attach
        attach(self.surface)
        self.coordinator=CatalogBrowserCoordinator(self.surface,PATHS,headless=True,driver=PROJECT/'tests/learning_os/exercise_catalog_driver.cjs').start()

    def submit(self):
        self.cmd('select',exercise='ponder-item-1');self.cmd('start')
        self.cmd('submit',data=FIXTURE['initial'],status='Aguardando autorização')
        self.cmd('authorization');self.assertEqual(self.peer.calls,[])
        self.assertEqual(len(self.s.harness.attempts('p')),1)

    def approve(self):
        c=self.runtime.call;e=c.exception_proposal('SYNTHETIC LOCAL REVIEW')
        c.approve_exception(e,exception_confirmation(e));c.approve(call_confirmation(c.review()))
        self.worker=threading.Thread(target=execute_approved,args=(self.s.session,));self.worker.start()

    def test_A_source_closed_pending_h1_retry_and_assisted_summary_without_f5(self):
        self.submit();self.approve();self.cmd('await_authorization',accepted=True)
        self.worker.join(10);self.assertFalse(self.worker.is_alive())
        self.cmd('continue',hint='H1');self.assertEqual(len(self.peer.calls),1)
        correction={'production':FIXTURE['initial']['production']+'; 2 theta = 43.361',
            'values':{**FIXTURE['initial']['values'],**FIXTURE['correction']['values']}}
        self.cmd('submit',data=correction,status='Verificação numérica aceita')
        self.cmd('finish');self.cmd('inspect')
        summary=self.s.harness.complete_summary('p')
        self.assertEqual(summary['result'],'assisted_correction');self.assertFalse(summary['independent_evidence_recorded'])
        self.assertFalse(summary['mastery_requirements_met']);self.assertEqual(self.s.harness.state('p')['slots'],{})
        self.assertEqual(self.original,[p.read_bytes() for p in self.history.paths])

    def test_B_pending_refresh_restart_cancel_no_generation_or_new_attempt(self):
        self.submit();attempt=self.s.harness.state('p')['current_attempt'];self.cmd('reload');self.cmd('authorization')
        self.shutdown();self.runtime.call=None;self.runtime.scope=None;self.launch()
        self.cmd('authorization');self.cmd('cancel_authorization');self.cmd('inspect')
        self.assertEqual(self.s.harness.state('p')['current_attempt'],attempt)
        self.assertEqual(self.runtime.store.records(),[]);self.assertEqual(self.peer.calls,[])

    def test_C_expiry_and_forged_browser_approval_fail_closed(self):
        self.submit();self.now=NOW+301
        self.cmd('await_authorization',accepted=False)
        host='127.0.0.1:'+str(self.surface.server.server_port)
        headers={'X-Learning-OS-Session':self.surface.capability,'Origin':'http://'+host,'Host':host,
            'Content-Type':'application/json','X-Learning-OS-Request':self.s.progress()['request_id']}
        for route in ('/api/approve','/api/session/authorize','/api/session/approve-exception'):
            status,_=self.http(route,headers,method='POST',body='{}');self.assertNotEqual(status,200)
        self.assertEqual(self.runtime.store.records(),[]);self.assertEqual(self.peer.calls,[]);self.cmd('inspect')

    def test_E_kiselev_uses_existing_offline_runtime_without_financial_authority(self):
        from tests.learning_os.domain_integration_fixture import WRONG,RIGHT
        self.peer.responses=['valid','valid']
        self.cmd('select',exercise='kiselev-p25-addition');self.cmd('start')
        self.cmd('submit',data=WRONG,status='Instrução aceita');self.cmd('continue')
        self.cmd('submit',data=RIGHT,status='Verificação numérica aceita');self.cmd('finish');self.cmd('inspect')
        self.assertEqual(self.runtime.store.records(),[])
        self.assertEqual(self.runtime.store.db.execute('SELECT count(*) FROM m7_proposals').fetchone()[0],0)
        self.assertEqual(self.s.harness.state('p')['slots'],{})
        self.assertEqual(len(self.s.harness.attempts('p')),0)
        self.assertEqual(self.s.harness.state('a')['hint_level'],'H1')
        self.assertEqual(Path(self.runtime.ordinary.ledger.db.execute('PRAGMA database_list').fetchone()[2]),self.s.session.journal_path)

    def test_F_catalog_metadata_must_be_ready_before_owned_context_is_ready(self):
        handler=self.surface.server.RequestHandlerClass;original=handler.do_GET
        waiting,release=threading.Event(),threading.Event();errors=[]
        def delayed(request):
            if request.path=='/api/catalog':waiting.set();release.wait(10)
            return original(request)
        handler.do_GET=delayed;old=self.coordinator.owner
        def navigate():
            try:self.cmd('select',exercise='ponder-item-1')
            except BaseException as error:errors.append(error)
        operation=threading.Thread(target=navigate);operation.start()
        try:
            self.assertTrue(waiting.wait(10))
            deadline=time.monotonic()+2
            while self.coordinator.owner is old and time.monotonic()<deadline:time.sleep(.02)
            self.assertIs(self.coordinator.owner,old,'context_ready_before_catalog_metadata')
        finally:
            release.set();operation.join(35)
        self.assertFalse(operation.is_alive());self.assertEqual(errors,[])
        self.assertIsNot(self.coordinator.owner,old);self.cmd('view',domain='p',phase='Input')
        self.assertEqual(self.peer.calls,[])

    def test_D_rejected_hint_recovers_ui_and_preserves_attempt(self):
        def h2(body):
            status,response=self.response(body)
            f=response['choices'][0]['message']['tool_calls'][0]['function']
            f['arguments']=f['arguments'].replace('hint:H1','hint:H2')
            response['choices'][0]['message']['reasoning_content']='UNSAFE_RUNTIME_SOURCE_SENTINEL'
            return status,response
        self.peer.responses=[h2];self.submit();self.approve();self.cmd('await_authorization',accepted=False)
        self.worker.join(10);self.assertFalse(self.worker.is_alive());self.cmd('inspect')
        self.assertEqual(self.s.harness.state('p')['hint_level'],'none')
        self.assertEqual(len(self.peer.calls),1);self.assertEqual(len(self.s.harness.attempts('p')),1)
        self.cmd('reload');self.assertEqual(len(self.peer.calls),1)

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})


def main():
    global PATHS
    cli=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):cli.add_argument('--'+name,required=True,type=Path)
    cli.add_argument('--test',action='append');cli.add_argument('--report',type=Path);PATHS=cli.parse_args()
    suite=unittest.TestSuite(ControlledBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(ControlledBrowserTests)
    r=unittest.TextTestRunner(verbosity=2).run(suite)
    if PATHS.report:PATHS.report.write_text(json.dumps({'tests':r.testsRun,'failures':len(r.failures),'errors':len(r.errors),'skips':len(r.skipped),'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}),encoding='utf-8')
    return 0 if r.wasSuccessful() and not r.skipped else 1


if __name__=='__main__':raise SystemExit(main())
