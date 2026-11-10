"""No old certificate, real path or existing database can activate development."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from learning_os.surface.catalog_launcher import validate_development_root,admit_state_root,run_development
from learning_os.surface.catalog_certification import certify,stage_specs
from learning_os.surface.projection import PROJECT


class CatalogLauncherTests(unittest.TestCase):
    def test_real_state_and_profile_paths_refused_without_open(self):
        for path in [PROJECT/'.learning-os-offline-state',PROJECT/'.learning-os-gate-b',PROJECT/'.hermes',PROJECT/'compasso']:
            with self.assertRaises(ValueError):validate_development_root(path)

    def test_only_named_disposable_temp_root_is_allowed(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-m6c-') as root:
            self.assertEqual(validate_development_root(root),Path(root).resolve())
        with tempfile.TemporaryDirectory() as root:
            with self.assertRaises(ValueError):validate_development_root(root)

    def test_unmarked_existing_database_is_never_opened_or_relabelled(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-m6c-') as root:
            folder=Path(root);db=folder/'learning-os.sqlite3';db.write_bytes(b'SYNTHETIC_PROTECTED')
            with self.assertRaises(RuntimeError):admit_state_root(folder)
            self.assertEqual(db.read_bytes(),b'SYNTHETIC_PROTECTED');self.assertFalse((folder/'.catalog-development.json').exists())

    def test_marker_is_identity_metadata_and_idempotent(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-m6c-') as root:
            folder=Path(root);admit_state_root(folder);admit_state_root(folder)
            self.assertFalse((folder/'learning-os.sqlite3').exists())
            (folder/'.catalog-development.json').write_text('{}')
            with self.assertRaises(RuntimeError):admit_state_root(folder)

    def test_json_reports_and_no_certificate_cannot_launch(self):
        for candidate in [None,{}, {'focused_passed':True},{'temporary_development_permitted':True}]:
            with patch('learning_os.surface.catalog_launcher.assert_unchanged') as verify:
                with self.assertRaisesRegex(RuntimeError,'fresh_catalog_certificate_required'):run_development(None,candidate)
                verify.assert_not_called()

    def test_legacy_activation_and_report_overwrite_refused_before_test(self):
        for args in [SimpleNamespace(enable_offline_surface=True,report=None),
                     SimpleNamespace(enable_offline_surface=False,report=PROJECT/'docs/setup/learning-os-m6b-results.json')]:
            with patch('learning_os.surface.catalog_certification.fingerprints') as read:
                with self.assertRaises(RuntimeError):certify(args)
                read.assert_not_called()

    def test_fresh_certification_has_all_6b_tests_and_all_browser_partitions(self):
        args=SimpleNamespace(**{key:Path('synthetic') for key in ['hermes_source','hermes_python','hermes_site_packages',
            'browser_node','browser_node_modules','browser_executable','poppler']})
        specs=stage_specs(args)
        names=[s['name'] for s in specs]
        self.assertEqual(names[:3],['original','core_and_domains','security_compatibility'])
        self.assertIn('catalog_units',names);self.assertEqual(names[-2:],['browser_original','browser_forwarded'])
        for module,count in [('catalog_browser_checks',10),('session_browser_checks',17),('ingestion_browser_checks',8),
                ('synchronization_browser_checks',8),('latency_browser_checks',2)]:
            self.assertEqual(sum(len(s['expected']) for s in specs if s.get('module')=='tests.learning_os.'+module),count)

    def test_normal_launcher_never_invokes_real_smoke(self):
        source=(PROJECT/'scripts/start-learning-os-catalog-development.ps1').read_text()
        self.assertIn('catalog_launcher',source)
        for forbidden in ['smoke_launcher','second_launcher','third_launcher','KIMI_API_KEY','EnableLive']:
            self.assertNotIn(forbidden,source)
