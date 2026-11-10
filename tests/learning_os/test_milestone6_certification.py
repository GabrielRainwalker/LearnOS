"""The final inventory must execute old and new requirements, never load passes."""
import copy
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from learning_os.surface.milestone6_certification import stage_specs, validate_execution, certify
from learning_os.surface.offline_stages import inventory


class Milestone6CertificationTests(unittest.TestCase):
    def args(self):
        return SimpleNamespace(**{k:Path('synthetic') for k in ('hermes_source','hermes_python',
            'hermes_site_packages','browser_node','browser_node_modules','browser_executable','poppler')},
            ingestion=True,complete_session=True)

    def test_all_prior_and_phase6_tests_are_included_once(self):
        specs=stage_specs(self.args());seen=[i for s in specs for i in s['expected']]
        self.assertEqual(len(seen),len(set(seen)))
        for ids in inventory(complete=True,ingestion=True).values():
            self.assertTrue(set(ids).issubset(seen))
        for module in ('test_domain_packages','test_multi_exercise_storage','test_domain_integration',
                'test_catalog_session','test_catalog_launcher','test_programming_boundary','test_milestone6_migration'):
            self.assertTrue(any(i.startswith('tests.learning_os.'+module+'.') for i in seen),module)
        self.assertEqual(sum('domain_runtime_checks.' in i for i in seen),10)
        self.assertEqual(sum('catalog_browser_checks.' in i for i in seen),10)
        self.assertEqual([s['name'] for s in specs[-2:]],['browser_original','browser_forwarded'])

    def sample(self):
        spec={'name':'one','kind':'unittest','expected':['test.one'],'snapshot':'same'}
        evidence={'name':'one','snapshot':'same','exit_code':0,'timeout':False,'remaining_pids':[],
            'scratch_removed':True,'telemetry':{'tests':[{'id':'test.one','outcome':'passed'}]}}
        return spec,evidence

    def test_absent_extra_reordered_or_duplicate_stage_fails(self):
        s,e=self.sample()
        for records in ([],[e,e],[{**e,'name':'other'}]):
            with self.assertRaises(RuntimeError):validate_execution([s],records)
        with self.assertRaises(RuntimeError):validate_execution([s,s],[e,e])

    def test_stale_failed_incomplete_and_unclean_stage_fails(self):
        s,e=self.sample()
        for updates in ({'snapshot':'old'},{'exit_code':1},{'timeout':True},
                {'remaining_pids':[1]},{'scratch_removed':False},{'cleanup_error':{}}):
            with self.assertRaises(RuntimeError):validate_execution([s],[{**e,**updates}])
        for outcome in ('running','skipped','failure','error'):
            dirty=copy.deepcopy(e);dirty['telemetry']['tests'][0]['outcome']=outcome
            with self.assertRaises(RuntimeError):validate_execution([s],[dirty])

    def test_success_requires_actual_complete_test_rows(self):
        s,e=self.sample();validate_execution([s],[e])
        dirty=copy.deepcopy(e);dirty['telemetry']['tests']=[]
        with self.assertRaises(RuntimeError):validate_execution([s],[dirty])

    def test_no_activation_report_override_or_state_path(self):
        for fields in ({'enable_offline_surface':True},{'report':Path('historical.json')},
                {'state_directory':Path('real.db')}):
            args=SimpleNamespace(**({'enable_offline_surface':False,'report':None,'state_directory':None}|fields))
            with patch('learning_os.surface.milestone6_certification.fingerprints') as read:
                with self.assertRaises(RuntimeError):certify(args)
                read.assert_not_called()

    def test_protected_integrity_never_opens_sqlite_connections(self):
        from learning_os.surface.milestone6_certification import protected_files
        with patch('sqlite3.connect',side_effect=AssertionError('database opened')):
            result=protected_files()
        self.assertEqual(sum(k.startswith('.learning-os-gate-b/') for k in result),3)
        self.assertTrue(any(k.startswith('docs/setup/learning-os-m6c') for k in result))

    def test_complete_runner_script_has_no_activation_or_smoke_path(self):
        from learning_os.surface.projection import PROJECT
        source=(PROJECT/'scripts/certify-learning-os-m6.ps1').read_text()
        self.assertIn('learning_os.surface.milestone6_certification',source)
        for forbidden in ('smoke_launcher','KIMI_API_KEY','EnableLive','StateDirectory','EnableDevelopmentCatalog'):
            self.assertNotIn(forbidden,source)

