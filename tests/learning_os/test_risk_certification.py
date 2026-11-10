import inspect
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from learning_os.surface.risk_certification import specs,certify,protected,CHANGED
from learning_os.surface.phase7b_certification import specs as prior_specs
from learning_os.surface.m7_readiness import readiness,financial_configuration


class RiskCertificationTests(unittest.TestCase):
    def args(self):
        return SimpleNamespace(**{n:Path('synthetic') for n in ('hermes_source','hermes_python',
            'hermes_site_packages','browser_node','browser_node_modules','browser_executable','poppler')},
            ingestion=True,complete_session=True)

    def test_complete_and_focused_prior_inventories_execute_without_omissions(self):
        args=self.args();planned=specs(args);complete,focused=prior_specs(args)
        ids=[t for s in planned for t in s['expected']]
        for old in complete: self.assertIn(old,planned)
        for old in focused: self.assertTrue(set(old['expected'])<=set(ids))
        self.assertEqual(len(ids),len(set(ids)))
        self.assertEqual(len({s['name'] for s in planned}),len(planned))
        self.assertEqual([s['name'] for s in planned[-2:]],['browser_original','browser_forwarded'])
        self.assertEqual(sum('risk_runtime_checks.' in i for i in ids),5)

    def test_prior_7b_evidence_and_journals_are_protected(self):
        with patch('sqlite3.connect',side_effect=AssertionError('no database open')): p=protected()
        self.assertTrue(any('learning-os-7b-runs/' in n for n in p))
        self.assertEqual(sum(n.startswith('.learning-os-gate-b/') for n in p),3)
        self.assertFalse(any(n.startswith('docs/setup/learning-os-risk-revision-runs/') for n in p))

    def test_activation_and_report_overrides_refused_before_fingerprints(self):
        for change in ({'enable_offline_surface':True},{'report':Path('old')},{'state_directory':Path('real')}):
            args=SimpleNamespace(**({'enable_offline_surface':False,'report':None,'state_directory':None}|change))
            with patch('learning_os.surface.risk_certification.fingerprints') as fp:
                with self.assertRaises(ValueError):certify(args)
                fp.assert_not_called()

    def test_readiness_distinguishes_acceptance_from_call_and_exception(self):
        r=readiness()
        self.assertTrue(r['risk_acceptance_recorded']);self.assertFalse(r['external_invoice_cap_required'])
        self.assertFalse(r['real_authorization_available']);self.assertFalse(r['prospective_exception_recorded'])
        self.assertFalse(r['durable_accounting_initialized']);self.assertEqual(r['new_real_grants'],0)
        self.assertIn('historical_unresolved',r['blockers'])
        self.assertNotIn('invoice_cap_unproven',r['blockers'])
        self.assertIn('docs/setup/learning-os-financial-risk-v1.json',financial_configuration())

    def test_runner_has_no_live_entrypoint_or_authority(self):
        import learning_os.surface.risk_certification as module
        source=inspect.getsource(module)
        for name in ('smoke_launcher','second_launcher','third_launcher','KIMI_API_KEY','authorize_real('):
            self.assertNotIn(name,source)
        self.assertIn('learning_os/surface/m7_risk.py',CHANGED)


if __name__=='__main__':unittest.main()
