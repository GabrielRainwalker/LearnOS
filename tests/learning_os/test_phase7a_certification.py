from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from learning_os.surface.phase7a_certification import specs,certify,protected_snapshot,legacy_audit


class Phase7aCertificationTests(unittest.TestCase):
    def args(self):
        return SimpleNamespace(**{k:Path('synthetic') for k in ('hermes_source','hermes_python','hermes_site_packages',
            'browser_node','browser_node_modules','browser_executable','poppler')},ingestion=True,complete_session=True)

    def test_focused_scope_preserves_complete_inventory_and_is_unique(self):
        old,focused=specs(self.args())
        self.assertEqual(len(old),101)
        self.assertEqual(sum(len(s['expected']) for s in old)+8,772)
        names=[s['name'] for s in focused];ids=[i for s in focused for i in s['expected']]
        self.assertEqual(len(names),len(set(names)));self.assertEqual(len(ids),len(set(ids)))
        self.assertEqual(names[-2:],['browser_original','browser_forwarded'])
        self.assertTrue(all(s in focused for s in old if s['kind']=='unittest'))
        self.assertEqual(sum('catalog_browser_checks.' in i for i in ids),10)
        self.assertEqual(sum('provider_contract_checks.' in i for i in ids),5)

    def test_no_state_report_or_legacy_activation(self):
        for value in ({'state_directory':Path('real')},{'report':Path('old.json')},{'enable_offline_surface':True}):
            args=SimpleNamespace(**({'state_directory':None,'report':None,'enable_offline_surface':False}|value))
            with patch('learning_os.surface.phase7a_certification.fingerprints') as read:
                with self.assertRaises(ValueError):certify(args)
                read.assert_not_called()

    def test_protection_hashes_real_databases_without_sqlite_open(self):
        with patch('sqlite3.connect',side_effect=AssertionError('database opened')):
            data=protected_snapshot()
        self.assertEqual(sum(k.startswith('.learning-os-gate-b/') for k in data),3)
        self.assertEqual(sum(k.startswith('.learning-os-offline-state/') for k in data),3)
        self.assertIn('docs/setup/learning-os-m6d-files.json',data)
        self.assertFalse(any('learning-os-7a-runs/' in k for k in data))

    def test_legacy_discrepancies_remain_failed_and_are_not_recertified(self):
        audit=legacy_audit()
        self.assertEqual(len(audit['mismatches']),102)
        self.assertFalse(audit['historical_manifest_valid'])
        self.assertFalse(audit['historical_evidence_recertified'])
        self.assertFalse(audit['exact_historical_invocation_known'])
        self.assertTrue(audit['report_stage_objects_equal'])

    def test_runner_never_issues_authority_or_runs_live_launcher(self):
        from learning_os.surface.projection import PROJECT
        source=(PROJECT/'learning_os/surface/phase7a_certification.py').read_text()
        for text in ('smoke_launcher','second_launcher','third_launcher','KIMI_API_KEY','authorize('):self.assertNotIn(text,source)


if __name__=='__main__':unittest.main()
