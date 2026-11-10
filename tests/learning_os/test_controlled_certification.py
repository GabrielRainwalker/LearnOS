import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


class ControlledCertificationTests(unittest.TestCase):
    def args(self):
        return SimpleNamespace(**{n:Path('synthetic') for n in ('hermes_source','hermes_python','hermes_site_packages',
            'browser_node','browser_node_modules','browser_executable','poppler')},ingestion=True,complete_session=True)

    def test_preserves_every_prior_stage_and_unique_test_identity(self):
        from learning_os.surface.controlled_certification import specs
        from learning_os.surface.risk_certification import specs as old
        args=self.args();a=old(args);b=specs(args)
        for stage in a:self.assertIn(stage,b)
        ids=[i for s in b for i in s['expected']]
        self.assertEqual(len(ids),len(set(ids)))
        self.assertEqual([s['name'] for s in b[-2:]],['browser_original','browser_forwarded'])
        self.assertEqual(len(a),108)
        self.assertEqual(sum('test_7c_preparation.' in i for i in ids),10)
        self.assertEqual(sum('preparation_runtime_checks.' in i for i in ids),4)

    def test_reports_cannot_mint_enablement_and_invalid_certificates_fail(self):
        from learning_os.surface.controlled_runtime import _LivePermit
        from learning_os.surface.m7_pricing import FinanceError
        with self.assertRaises(FinanceError):_LivePermit.attended({'passed':True},lambda:{},None,lambda _: 'yes')
        with self.assertRaises(FinanceError):_LivePermit()

    def test_protected_inputs_exclude_only_own_generated_evidence(self):
        from learning_os.surface.controlled_certification import protected
        data=protected()
        self.assertFalse(any(k.startswith('docs/setup/learning-os-7cd-runs/') for k in data))
        self.assertTrue(any(k.startswith('docs/setup/learning-os-risk-revision-runs/') for k in data))
        self.assertEqual(sum(k.startswith('.learning-os-gate-b/') for k in data),3)

    def test_no_activation_or_mutable_result_override_in_offline_certification(self):
        from learning_os.surface.controlled_certification import certify
        for changes in ({'enable_offline_surface':True},{'state_directory':Path('real')},{'report':Path('old')}):
            a=SimpleNamespace(**({'enable_offline_surface':False,'state_directory':None,'report':None}|changes))
            with patch('learning_os.surface.controlled_certification.fingerprints') as fp:
                with self.assertRaises(ValueError):certify(a)
                fp.assert_not_called()

    def test_launcher_defaults_cannot_choose_real_mode_or_import_old_reports(self):
        import inspect
        from learning_os.surface import controlled_launcher
        source=inspect.getsource(controlled_launcher)
        self.assertIn('certificate,_=certify(a)',source)
        self.assertIn('if a.offline_session or a.reviewed_real_session:',source)
        self.assertNotIn('smoke_launcher',source)
        self.assertNotIn('KIMI_API_KEY',source)

    def test_only_temporary_marked_ponder_state_can_be_initialized(self):
        import tempfile
        from learning_os.surface.controlled_launcher import isolated_state
        from learning_os.harness.policy import Harness
        with tempfile.TemporaryDirectory(prefix='learning-os-m6c-controlled-unit-') as t:
            root=Path(t);isolated_state(root)
            h=Harness(root/'learning-os.sqlite3')
            try:self.assertEqual(h._store.db.execute('SELECT version FROM metadata').fetchone()[0],4)
            finally:h.close()
            isolated_state(root)
            (root/'.controlled-isolated.json').write_text('{}')
            with self.assertRaises(ValueError):isolated_state(root)
        with self.assertRaises(ValueError):isolated_state(Path('real-learner-state'))

    def test_pricing_loader_rejects_secret_paths_before_any_read(self):
        from learning_os.surface.controlled_launcher import read_reviewed_pricing
        from learning_os.surface.m7_pricing import FinanceError
        for name in ('relative.json','C:/Users/SYNTHETIC/profiles/learning-os/prices.json',
                     'C:/SYNTHETIC/.hermes/prices.json','C:/SYNTHETIC/auth.json','C:/SYNTHETIC/key.env'):
            with patch('pathlib.Path.open',side_effect=AssertionError('must not read')):
                with self.assertRaises(FinanceError):read_reviewed_pricing(Path(name))

    def test_commit_during_progress_read_keeps_polling_without_inventing_phase(self):
        from learning_os.surface.controlled_session import reconcile_snapshot
        auth={'status':'accepted','local_approval_required':False}
        public={'phase':'Diagnose','hint_level':'none'}
        self.assertEqual(reconcile_snapshot(public,auth)['status'],'running')
        self.assertEqual(public,{'phase':'Diagnose','hint_level':'none'})
        self.assertEqual(reconcile_snapshot({'phase':'Intervene','hint_level':'H1'},auth),auth)
        self.assertEqual(reconcile_snapshot({'phase':'Diagnose','hint_level':'H1'},auth),auth)

    def test_socket_witness_preserves_partial_bytes_when_browser_aborts(self):
        import io
        from tests.learning_os.socket_output_witness import SocketOutputWitness
        class Handler:
            path='/api/session/progress'
            headers={'X-Learning-OS-Owned-View':'SYNTHETIC'}
            def setup(self):self.wfile=io.BytesIO()
            def finish(self):pass
            def reply(self,*args,**kwargs):
                self.wfile.write(b'partial-output');raise BrokenPipeError()
        surface=SimpleNamespace(server=SimpleNamespace(RequestHandlerClass=Handler),owner_token='SYNTHETIC')
        witness=SocketOutputWitness(surface);handler=Handler();handler.setup()
        try:
            with self.assertRaises(BrokenPipeError):handler.reply()
        finally:handler.finish()
        self.assertEqual(witness.snapshot(),{'responses':1,'complete':True,'text':'partial-output'})
        surface.owner_token='ROTATED'
        self.assertEqual(witness.snapshot(),{'responses':0,'complete':True,'text':''})


if __name__=='__main__':unittest.main()
