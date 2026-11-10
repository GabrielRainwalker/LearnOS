import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from learning_os.surface.projection import PROJECT,PIN
from learning_os.surface.ingestion_certification import run_application,certify
from learning_os.surface.offline_stages import inventory,stage_plan,validate_aggregate


class IngestionActivationTests(unittest.TestCase):
    def test_saved_report_never_authorizes_activation(self):
        for value in (None,{'offline_passed':True},{'offline_session_permitted':True}):
            with self.assertRaises(RuntimeError):run_application(None,value)

    def test_legacy_or_historical_report_refused_before_tests(self):
        for args in (SimpleNamespace(enable_offline_surface=True),
                     SimpleNamespace(enable_offline_surface=False,report=PROJECT/'docs/setup/learning-os-session-results.json')):
            with patch('learning_os.surface.ingestion_certification.certify_stages') as run:
                with self.assertRaises(RuntimeError):certify(args)
                run.assert_not_called()

    def test_private_source_state_cannot_use_unprotected_repository_paths(self):
        args=SimpleNamespace(enable_offline_surface=False,report=None,state_directory=PROJECT/'.learning-os-arithmetic-state',hermes_source=Path('synthetic/source'))
        with self.assertRaises(RuntimeError):certify(args)

    def test_every_original_test_is_retained(self):
        old=inventory(complete=True);new=inventory(complete=True,ingestion=True)
        self.assertEqual(sum(map(len,old.values()))+46,533)
        for name,ids in old.items():self.assertEqual(new[name],ids)
        self.assertEqual(len(new['ingestion_runtime_checks']),8)
        self.assertEqual(len(new['ingestion_browser_checks']),8)

    def test_mandatory_new_stages_are_unique_and_last_browser_checks_retained(self):
        args=SimpleNamespace(ingestion=True,**{n:Path('synthetic') for n in ('hermes_source','hermes_python','hermes_site_packages','browser_node','browser_node_modules','browser_executable','poppler')})
        plan=list(stage_plan(args,inventory(complete=True,ingestion=True),complete=True))
        ids=[i for stage in plan for i in stage['expected']]
        self.assertEqual(len(ids),len(set(ids)))
        self.assertEqual([s['name'] for s in plan][-2:],['browser_original','browser_forwarded'])
        self.assertEqual(len([s for s in plan if s['name'].startswith('ingestion_browser_checks_')]),2)

    def test_incomplete_aggregate_is_never_certified(self):
        args=SimpleNamespace(ingestion=True,**{n:Path('synthetic') for n in ('hermes_source','hermes_python','hermes_site_packages','browser_node','browser_node_modules','browser_executable','poppler')})
        report={'inventory':inventory(complete=True,ingestion=True),'fingerprints':{'hermes_commit':PIN},'stages':[]}
        with self.assertRaises(RuntimeError):validate_aggregate(report,args,complete=True)
