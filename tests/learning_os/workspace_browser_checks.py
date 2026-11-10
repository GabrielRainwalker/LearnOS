"""Actual Edge/Hermes workspace entry, no provider credentials or paid traffic."""
import argparse
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.surface.catalog_session import CatalogSession, CatalogDevelopmentPermit
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.offline_provider import KimiMock
from tests.learning_os.domain_integration_fixture import prepared, WRONG, RIGHT
from tests.learning_os import catalog_browser_checks as prior

PATHS = None
MEASUREMENTS = []


class WorkspaceBrowserTests(unittest.TestCase):
    def cmd(self, *args, **kwargs):
        try:
            return prior.CatalogBrowserTests.cmd(self, *args, **kwargs)
        except RuntimeError as error:
            state=self.s.harness.state(self.s.active_id) if self.s.active_id else {}
            trace={'protocol':getattr(error,'diagnostics',{}),
                   'phase':state.get('phase'),'stopped':state.get('stopped'),
                   'journal':[(r[0],r[1]) for r in self.s.session.journal.execute('SELECT kind,status FROM requests ORDER BY rowid DESC LIMIT 6')]}
            raise AssertionError(json.dumps(trace,sort_keys=True)) from error
    http = prior.CatalogBrowserTests.http
    shutdown = prior.CatalogBrowserTests.shutdown
    def launch(self):
        from learning_os.surface.server import LocalSurface
        from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
        from learning_os.surface.projection import PROJECT
        from tests.learning_os.socket_output_witness import attach
        self.s=CatalogSession(self.home/'learning-os.sqlite3',self.home/'surface.sqlite3',self.runtime,self.permit)
        if self._testMethodName=='test_workspace_read_failure_has_explicit_read_only_recovery':
            original=self.s.workspace;self.workspace_reads=0
            def fail_once():
                self.workspace_reads+=1
                if self.workspace_reads==1:raise ValueError('SYNTHETIC_PRIVATE_SENTINEL')
                return original()
            self.s.workspace=fail_once
        self.surface=LocalSurface(self.s,self.permit).start();attach(self.surface)
        self.coordinator=CatalogBrowserCoordinator(self.surface,PATHS,headless=True,
            driver=PROJECT/'tests/learning_os/exercise_catalog_driver.cjs').start()

    def setUp(self):
        prior.PATHS = PATHS
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-m6c-workspace-browser-')
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        harness, self.identity = prepared(self.home/'learning-os.sqlite3', close_attempts=False)
        harness.close()
        self.peer = KimiMock(self.home).__enter__()
        self.addCleanup(lambda: self.peer.__exit__(None,None,None))
        self.runtime = OwnedMockForwardingRuntime(PATHS.hermes_source, PATHS.hermes_python,
            PATHS.hermes_site_packages, self.peer.target, self.home/'surface.sqlite3')
        self.addCleanup(self.runtime.close)
        self.permit = CatalogDevelopmentPermit({},self.home,workspace=True)
        self.s = self.surface = self.coordinator = None
        self.checks = []
        self.addCleanup(self.shutdown)
        self.launch()

    def tearDown(self):
        MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})

    def test_practice_entry_revokes_source_and_uses_actual_hermes_h1(self):
        self.cmd('workspace')
        self.cmd('select',exercise='kiselev-p25-addition',entry='practice')
        self.cmd('practice')
        headers = {'Host':f'127.0.0.1:{self.surface.server.server_port}',
            'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        status,body = self.http('/api/session/source', headers)
        self.assertEqual(status,403); self.assertNotIn(b'verbatim',body)
        self.checks.append('server_practice_source_delivery_denied')
        self.assertEqual(self.s.harness.attempts('a'),[])
        self.cmd('start')
        self.cmd('submit',data=WRONG,status='Instrução aceita')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.s.harness.state('a')['hint_level'],'H1')
        self.cmd('continue')
        self.cmd('submit',data=RIGHT,status='Verificação numérica aceita')
        self.cmd('workspace_refresh_stability')
        self.cmd('finish'); self.cmd('inspect')
        summary = self.s.harness.complete_summary('a')
        self.assertEqual(summary['result'],'assisted_correction')
        self.assertFalse(summary['independent_evidence_recorded'])
        self.assertTrue(summary['prior_answer_exposure'])
        self.assertEqual(len(self.peer.calls),1)
        self.checks += ['actual_hermes_https_h1','exact_existing_generation_count','assisted_not_independent',
                        'historical_answer_exposure_preserved']

    def test_practice_refresh_restart_and_reading_switch_preserve_attempt_identity(self):
        self.cmd('select',exercise='ponder-item-1',entry='practice'); self.cmd('practice')
        self.cmd('reload'); self.cmd('practice')
        self.cmd('popup'); self.cmd('start')
        self.cmd('save',data={'production':'WORKSPACE_DRAFT','values':{}})
        before = self.s.harness.attempts('p')
        self.shutdown(); self.launch()
        self.cmd('view',domain='p',production='WORKSPACE_DRAFT',phase='ClosedAttempt')
        self.assertEqual(self.s.harness.attempts('p'),before)
        self.cmd('pause'); self.cmd('workspace')
        self.cmd('select',exercise='kiselev-p25-addition',entry='reading')
        self.cmd('view',domain='a',phase='Input'); self.cmd('inspect',absent='WORKSPACE_DRAFT')
        self.assertTrue(self.s.progress()['source_available'])
        self.assertEqual(self.peer.calls,[])
        self.checks += ['same_attempt_after_restart','reading_entry_authorized','no_generation_on_navigation']

    def test_workspace_read_failure_has_explicit_read_only_recovery(self):
        self.cmd('recover_workspace')
        self.cmd('workspace');self.cmd('inspect')
        self.assertGreaterEqual(self.workspace_reads,2)
        self.assertEqual(self.peer.calls,[])
        self.assertEqual(self.s.harness.attempts('p'),[])
        self.assertEqual(self.s.harness.attempts('a'),[])
        self.checks += ['failed_read_creates_no_attempt','recovery_generates_no_model_request']

    def test_app_profile_permit_uses_existing_browser_and_persists_draft(self):
        from learning_os.app.profiles import propose_profile,create_profile
        from learning_os.app.permit import OfflineAppPermit
        from learning_os.app.release import ReleaseAuthority
        self.shutdown();self.runtime.close()
        proposal=propose_profile(self.home/'.learning-os-app-state','Synthetic learner')
        self.home=create_profile(proposal,proposal.confirmation)
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,
            PATHS.hermes_site_packages,self.peer.target,self.home/'surface.sqlite3')
        self.addCleanup(self.runtime.close);self.addCleanup(self.shutdown)
        # Synthetic in-memory release admission, not a persisted report/grant.
        # Seal issuance/loading has separate tests and requires the full run.
        authority=object.__new__(ReleaseAuthority);authority.fingerprints={}
        with patch.object(ReleaseAuthority,'verify') as verify:
            self.permit=OfflineAppPermit(authority,self.home,self.runtime)
        verify.assert_called_once()
        self.launch();self.cmd('select',exercise='ponder-item-1',entry='practice');self.cmd('start')
        self.cmd('save',data={'production':'APP_PROFILE_DRAFT','values':{}})
        before=self.s.harness.attempts('p')
        self.shutdown();self.launch()
        self.cmd('view',domain='p',production='APP_PROFILE_DRAFT');self.cmd('inspect')
        self.assertEqual(self.s.harness.attempts('p'),before)
        self.assertEqual(self.peer.calls,[])
        self.checks += ['app_profile_permit_bound','app_profile_restart_preserves_identity','no_development_root_adoption']


def main():
    global PATHS
    p = argparse.ArgumentParser()
    for n in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        p.add_argument('--'+n,required=True,type=Path)
    p.add_argument('--test',action='append'); p.add_argument('--report',type=Path)
    PATHS = p.parse_args()
    suite = unittest.TestSuite(WorkspaceBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(WorkspaceBrowserTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    report = {'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),
        'skips':len(result.skipped),'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),
        'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report: PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__ == '__main__': raise SystemExit(main())
