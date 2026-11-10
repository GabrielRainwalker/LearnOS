import inspect
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from learning_os.surface.phase7b_certification import specs,certify,protected_snapshot
from learning_os.surface.phase7a_certification import specs as prior_specs
from learning_os.surface.m7_readiness import readiness,financial_configuration


class Phase7bCertificationTests(unittest.TestCase):
    def args(self):
        return SimpleNamespace(**{k:Path('synthetic') for k in ('hermes_source','hermes_python','hermes_site_packages',
            'browser_node','browser_node_modules','browser_executable','poppler')},ingestion=True,complete_session=True)

    def test_every_prior_7a_stage_is_preserved_without_duplicate_tests(self):
        old,planned=specs(self.args());_,prior=prior_specs(self.args())
        self.assertTrue(all(s in planned for s in prior));self.assertEqual(len(old),101)
        self.assertEqual(len(planned),47)
        ids=[t for s in planned for t in s['expected']]
        self.assertEqual(len(ids),len(set(ids)));self.assertEqual(sum('m7_runtime_checks.' in t for t in ids),3)
        self.assertEqual([s['name'] for s in planned[-2:]],['browser_original','browser_forwarded'])

    def test_real_state_activation_and_report_overrides_are_refused(self):
        for change in ({'enable_offline_surface':True},{'state_directory':Path('real')},{'report':Path('old.json')}):
            args=SimpleNamespace(**({'enable_offline_surface':False,'state_directory':None,'report':None}|change))
            with patch('learning_os.surface.phase7b_certification.fingerprints') as read:
                with self.assertRaises(ValueError):certify(args)
                read.assert_not_called()

    def test_prior_artifacts_and_real_state_are_only_hashed(self):
        with patch('sqlite3.connect',side_effect=AssertionError('no DB open')):data=protected_snapshot()
        self.assertTrue(any('learning-os-7a-runs/' in k for k in data))
        self.assertEqual(sum(k.startswith('.learning-os-gate-b/') for k in data),3)
        self.assertFalse(any('learning-os-7b-runs/' in k for k in data))

    def test_read_only_readiness_preserves_historical_unknown_hold_and_blocks_live(self):
        status=readiness()
        self.assertEqual(status['historical_carried_micro_usd'],56991)
        self.assertEqual(status['historical_unresolved_reservations'],1)
        self.assertFalse(status['real_authorization_available']);self.assertFalse(status['invoice_cap_proven'])
        self.assertNotIn('invoice_cap_unproven',status['blockers'])
        self.assertFalse(status['external_invoice_cap_required'])
        self.assertTrue(status['risk_acceptance_recorded'])
        self.assertIn('individual_approval_required',status['blockers'])

    def test_financial_configuration_covers_price_sources_and_git_preservation(self):
        data=financial_configuration()
        self.assertIn('.gitignore',data);self.assertIn('.gitattributes',data)
        self.assertEqual(sum('source-snapshots/' in k for k in data),4)

    def test_new_runner_never_imports_a_live_smoke_launcher(self):
        import learning_os.surface.phase7b_certification as module
        text=inspect.getsource(module)
        for word in ('smoke_launcher','second_launcher','third_launcher','KIMI_API_KEY','authorize_real('):self.assertNotIn(word,text)


if __name__=='__main__':unittest.main()
