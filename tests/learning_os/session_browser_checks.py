"""A-J through the manual UI, owned Edge, real Hermes and local HTTPS transport."""
import argparse
import http.client
import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from learning_os.surface.browser_owner import SessionBrowserCoordinator
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.projection import PROJECT
from learning_os.surface.server import LocalSurface,_AcceptancePermit
from learning_os.surface.session import SurfaceSession
from tests.learning_os.test_harness import FIXTURE

PATHS=None
MEASUREMENTS=[]


class CompleteBrowserTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-complete-browser-')
        self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name)
        self.peer=KimiMock(self.home).__enter__()
        self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,
            self.peer.target,self.home/'surface.db')
        self.addCleanup(self.runtime.close)
        self.session=self.surface=self.coordinator=None
        self.addCleanup(self.shutdown)
        self.checks=[]
        self.launch()

    def launch(self,*,headed=False,production=False):
        self.session=SurfaceSession(self.home/'core.db',self.home/'surface.db',self.runtime,complete=True)
        self.surface=LocalSurface(self.session,_AcceptancePermit()).start()
        self.coordinator=SessionBrowserCoordinator(self.surface,PATHS,headless=not headed,
            driver=None if production else PROJECT/'tests/learning_os/session_browser_driver.cjs').start()

    def shutdown(self):
        errors=[]
        for attribute in ('coordinator','surface','session'):
            resource=getattr(self,attribute)
            try:
                if resource:resource.close()
            except BaseException as error:errors.append(error)
            finally:setattr(self,attribute,None)
        if errors:raise ExceptionGroup('complete_browser_cleanup_failed',errors)

    def command(self,action,**kwargs):
        owner=self.coordinator.owner
        owner.send(json.dumps({'action':action,**kwargs}))
        if action in ('start','finish_input'):
            deadline=time.monotonic()+75
            while self.coordinator.owner is owner and not self.coordinator.failures and time.monotonic()<deadline:
                time.sleep(.05)
            if self.coordinator.failures:self.evidence={'closure_diagnostics':self.coordinator.diagnostics}
            self.assertFalse(self.coordinator.failures,self.coordinator.diagnostics)
            self.assertIsNot(self.coordinator.owner,owner)
            self.assertTrue(owner.closed)
            self.assertEqual(owner.evidence['remaining_pids'],[])
            self.assertTrue(owner.evidence['handles_released'])
            self.checks+=['owned_context_destroyed','process_tree_drained','handles_released','fresh_context_opened']
            return None
        try:reply=owner.wait_event('checked',60)
        except RuntimeError as error:
            self.evidence={'browser_protocol':getattr(error,'diagnostics',{})}
            self.fail(str(getattr(error,'diagnostics',{})))
        self.assertTrue(reply['checks'])
        self.checks+=reply['checks']
        return reply

    def http(self,headers,path='/api/session/source',method='GET',body=None):
        conn=http.client.HTTPConnection('127.0.0.1',self.surface.server.server_port,timeout=10)
        try:
            conn.request(method,path,body=body,headers=headers)
            response=conn.getresponse();data=response.read()
            return response.status,data
        finally:conn.close()

    def tearDown(self):
        MEASUREMENTS.append({'scenario':self._testMethodName,'checks':list(self.checks),
                             'mock_generations':len(self.peer.calls),'real_provider_requests':0})

    def test_A_independent_numerical_success(self):
        self.command('reading');self.command('start');self.command('closed')
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'two_theta_deg':'43,36'}}
        self.command('submit',data=data)
        self.command('finish',expected='Sucesso numérico independente')
        self.command('reload');self.command('inspect')
        self.assertEqual(self.peer.calls,[])
        self.assertFalse(self.session.progress()['summary']['mastery_requirements_met'])

    def test_B_assisted_correction_and_targeted_hint(self):
        self.command('reading');self.command('start')
        self.command('submit',data=FIXTURE['initial'])
        self.assertEqual(self.session.snapshot()['hint_level'],'H2')
        self.command('continue');self.command('submit',data=FIXTURE['correction'])
        self.command('finish',expected='Correção assistida');self.command('inspect')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_C_incomplete_attempt_same_identity(self):
        self.command('start')
        self.command('submit',data={'production':'d = pending','values':{'dhkl_nm':'0,2087'}})
        identity=self.session.harness.state(self.session.session_id)['current_attempt']
        self.command('reload',feedback='incompleta')
        self.command('submit',data={'production':'theta = pending','values':{'theta_deg':'21,68'}})
        self.assertEqual(self.session.harness.state(self.session.session_id)['current_attempt'],identity)
        self.command('finish',expected='Trabalho incompleto')
        self.assertEqual(self.peer.calls,[])

    def test_D_invalid_instruction_id_is_withheld(self):
        def invalid(body):
            response=self.peer.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':'invented','diagnosis':'sem_execucao'})
            return 200,response
        self.peer.responses=[invalid]
        self.command('start');result=self.command('submit',data=FIXTURE['initial'])
        self.assertIn('retida',result['status'])
        self.assertEqual(self.session.snapshot()['hint_level'],'none')
        self.assertEqual(len(self.peer.calls),1)
        self.command('inspect')

    def test_E_refresh_saved_draft_and_unsubmitted_marker(self):
        self.command('start')
        data={'production':'d = <img src=x onerror=alert(1)>','values':{'dhkl_nm':'0,2'}}
        self.command('fill',data=data);self.command('save',data=data)
        self.command('reload',production=data['production']);self.command('inspect')
        self.assertEqual(self.peer.calls,[])
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[0]['production'],'')

    def test_F_application_restart_resumes_progress(self):
        self.command('start');self.command('submit',data={'production':'d = pending','values':{'dhkl_nm':.2087}})
        data={'production':'theta = draft','values':{'theta_deg':'21,68'}}
        self.command('save',data=data)
        before=self.session.harness.attempts(self.session.session_id)
        self.shutdown();self.launch()
        self.command('reload',production=data['production'],feedback='Rascunho salvo')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),before)
        self.command('closed');self.command('inspect')

    def test_G_assisted_mastery_forgery_cannot_write_evidence(self):
        self.command('start');self.command('submit',data=FIXTURE['initial'])
        self.command('continue');self.command('submit',data=FIXTURE['correction']);self.command('forge')
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})
        self.command('finish',expected='Correção assistida')

    def test_H_completion_summary_survives_restart(self):
        self.command('start');self.command('submit',data={'production':'d = pending','values':{}})
        self.command('finish',expected='Trabalho incompleto')
        before=self.session.progress()['summary']
        self.shutdown();self.launch();self.command('reload');self.command('inspect')
        self.assertEqual(self.session.progress()['summary'],before)
        self.assertTrue(before['closed'])

    def test_I_revocation_popup_cache_and_stale_capability(self):
        self.command('reading');self.command('popup')
        headers={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.assertEqual(self.http(headers)[0],200)
        # Separate proof: revoke access while the old, source-bearing browser
        # remains alive. Source closure alone cannot start the attempt.
        request=self.session.snapshot()['request_id']
        token=self.session.harness.revoke_source(self.session.session_id,request)
        self.assertEqual(self.http(headers)[0],403)
        self.assertEqual(self.session.harness.state(self.session.session_id)['phase'],'Input')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        self.checks+=['source_revoked_before_browser_destroyed','no_attempt_from_revocation_alone']
        self.command('start')
        self.assertEqual(self.http(headers)[0],403)
        self.checks.append('old_capability_rejected')
        self.command('closed');self.command('inspect')

    def test_J_mock_failure_preserves_work_without_leakage(self):
        self.peer.responses=[(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
        self.command('start');result=self.command('submit',data=FIXTURE['initial'])
        self.assertIn('retida',result['status'])
        self.command('reload',feedback='retida');self.command('inspect')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.session.harness.attempts(self.session.session_id)[0]['status'],'incorrect')

    def test_K_headed_owner_uses_identical_closure_path(self):
        self.shutdown();self.launch(headed=True)
        self.command('reading');self.command('start');self.command('closed')
        self.assertEqual(self.peer.calls,[])

    def test_L_production_browser_broker_protocol(self):
        self.shutdown();self.launch(production=True)
        old=self.coordinator.owner
        self.assertEqual(Path(old.child.args[1]),PROJECT/'learning_os/surface/owned_browser.cjs')
        headers={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token,
                 'X-Learning-OS-Request':self.session.snapshot()['request_id'],
                 'Origin':f'http://127.0.0.1:{self.surface.server.server_port}'}
        self.assertEqual(self.http(headers,'/api/session/start','POST',b'')[0],200)
        deadline=time.monotonic()+75
        while self.coordinator.owner is old and not self.coordinator.failures and time.monotonic()<deadline:time.sleep(.05)
        self.assertFalse(self.coordinator.failures,self.coordinator.diagnostics)
        self.assertIsNot(self.coordinator.owner,old)
        self.assertTrue(old.evidence['handles_released'])
        self.assertEqual(self.http(headers)[0],403)
        self.assertEqual(self.session.snapshot()['phase'],'ClosedAttempt')
        self.checks+=['production_broker_used','production_ack_verified','production_old_capability_refused','production_closed_phase']

    def test_M_uncertain_ack_does_not_start_independent_attempt(self):
        self.command('reading');self.command('uncertain_ack')
        self.coordinator.owner.send(json.dumps({'action':'start'}))
        deadline=time.monotonic()+30
        while not self.coordinator.failures and time.monotonic()<deadline:time.sleep(.05)
        self.assertEqual(self.coordinator.failures,['browser_closure_failed'])
        self.assertEqual(self.session.harness.state(self.session.session_id)['phase'],'Input')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        headers={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.assertEqual(self.http(headers)[0],403)
        self.checks+=['uncertain_ack_withheld','uncertain_ack_has_no_attempt','uncertain_ack_source_revoked']

    def test_N_owner_termination_does_not_start_independent_attempt(self):
        self.command('reading')
        owner=self.coordinator.owner
        owner.job.capture();owner.child.kill();owner.child.wait(15)
        headers={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token,
                 'X-Learning-OS-Request':self.session.snapshot()['request_id'],
                 'Origin':f'http://127.0.0.1:{self.surface.server.server_port}'}
        self.assertEqual(self.http(headers,'/api/session/start','POST',b'')[0],200)
        deadline=time.monotonic()+30
        while not self.coordinator.failures and time.monotonic()<deadline:time.sleep(.05)
        self.assertEqual(self.coordinator.failures,['browser_closure_failed'])
        self.assertEqual(self.session.harness.state(self.session.session_id)['phase'],'Input')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        self.assertEqual(self.http(headers)[0],403)
        self.assertTrue(owner.closed,self.coordinator.diagnostics)
        self.checks+=['terminated_owner_withheld','terminated_owner_has_no_attempt','terminated_owner_source_revoked','terminated_owner_resources_released']

    def test_O_missing_source_evidence_refuses_browser_start(self):
        self.command('reading')
        self.session.harness._store.db.execute('DELETE FROM source_links')
        self.command('start_refused')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        self.assertEqual(self.peer.calls,[])
        self.checks.append('missing_evidence_has_no_attempt_or_generation')

    def test_P_unsupported_gap_does_not_receive_angle_hint(self):
        self.command('start')
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'dhkl_nm':.9}}
        result=self.command('submit',data=data)
        self.assertIn('não possui intervenção',result['status'])
        self.assertEqual(self.session.snapshot()['hint_level'],'none')
        self.command('finish',expected='Lacuna sem intervenção suportada')
        self.assertEqual(self.peer.calls,[])

    def test_Q_finish_reading_closes_source_without_creating_attempt(self):
        self.command('reading');self.command('popup');self.command('finish_input')
        self.command('reload');self.command('inspect')
        progress=self.session.progress()
        self.assertTrue(progress['stopped'])
        self.assertEqual(progress['summary']['result'],'incomplete_work')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        self.assertEqual(self.peer.calls,[])
        self.checks+=['reading_finish_revoked_and_destroyed','reading_finish_has_no_attempt','reading_finish_no_generation']
        before=progress['summary']
        self.shutdown();self.launch();self.command('reload');self.command('inspect')
        self.assertEqual(self.session.progress()['summary'],before)
        self.assertFalse(self.session.progress()['source_available'])
        self.checks+=['reading_finish_restart_summary','reading_finish_restart_source_revoked']


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path)
    args=parser.parse_args();PATHS=args
    suite=unittest.TestSuite(CompleteBrowserTests(name) for name in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(CompleteBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
            'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if args.report:args.report.write_text(json.dumps(report,indent=2),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
