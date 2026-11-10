"""No report/flag/path can activate a real provider or overwrite historical state."""
import json
import subprocess
import sys
import tempfile
import threading
import queue
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock,patch

from learning_os.surface.browser_owner import SessionBrowserCoordinator
from learning_os.surface.projection import PROJECT
from learning_os.surface.session_certification import (StateLock,validate_state_directory,mock_responses,
    evidence_hashes,certify_session,run_application,REPORT)


class SessionLauncherTests(unittest.TestCase):
    def test_protected_profiles_references_and_financial_paths_rejected(self):
        source=PROJECT/'synthetic-hermes/source'
        paths=[PROJECT,PROJECT/'.learning-os-gate-b',PROJECT/'.learning-os-gate-b/child',
               PROJECT/'profiles/learning-os',PROJECT/'.hermes',source.parent/'state']
        paths += [PROJECT/p/'state' for p in ('compasso','learn','p_pdf_plan','docs','learning_os','tests','scripts','.git')]
        for path in paths:
            with self.subTest(path=path),self.assertRaises(RuntimeError):validate_state_directory(path,source)

    def test_existing_offline_state_location_is_allowed_without_opening_it(self):
        folder=PROJECT/'.learning-os-offline-state'
        self.assertEqual(validate_state_directory(folder,PROJECT/'synthetic-hermes/source'),folder)

    def test_second_supervisor_denied_then_lock_reusable(self):
        with tempfile.TemporaryDirectory() as folder:
            with StateLock(folder):
                with self.assertRaises(RuntimeError):
                    with StateLock(folder):pass
            with StateLock(folder):pass

    def test_process_crash_releases_state_ownership(self):
        with tempfile.TemporaryDirectory() as folder:
            code="import os,sys; from learning_os.surface.session_certification import StateLock; lock=StateLock(sys.argv[1]); lock.__enter__(); os._exit(17)"
            child=subprocess.run([sys.executable,'-B','-c',code,folder],capture_output=True,timeout=15)
            self.assertEqual(child.returncode,17)
            with StateLock(folder):pass

    def test_json_report_and_no_permit_cannot_launch(self):
        for permit in (None,{'offline_passed':True},{'offline_session_permitted':True}):
            with self.assertRaises(RuntimeError):run_application(None,permit)

    def test_unknown_mock_scenario_has_no_fallback(self):
        for scenario in ('real','kimi','smoke','fourth','https://api.moonshot.ai'):
            with self.assertRaises(RuntimeError):mock_responses(scenario)
        self.assertEqual(mock_responses('normal'),[])
        self.assertEqual(mock_responses('provider-failure')[0][0],503)
        self.assertTrue(callable(mock_responses('invalid-id')[0]))

    def test_old_certificate_and_stage_files_are_read_only_evidence(self):
        before=evidence_hashes()
        self.assertEqual(len(before),56)
        self.assertEqual(evidence_hashes(),before)

    def test_legacy_activation_flag_refused_before_any_certification(self):
        args=SimpleNamespace(enable_offline_surface=True)
        with patch('learning_os.surface.session_certification.certify_stages') as run:
            with self.assertRaises(RuntimeError):certify_session(args)
            run.assert_not_called()

    def test_historical_report_destination_refused_before_testing(self):
        args=SimpleNamespace(enable_offline_surface=False,report=PROJECT/'docs/setup/learning-os-kimi-third-smoke-results.json')
        with patch('learning_os.surface.session_certification.certify_stages') as run:
            with self.assertRaises(RuntimeError):certify_session(args)
            run.assert_not_called()

    def test_supervisor_survives_the_owned_window_transition(self):
        coordinator=SessionBrowserCoordinator.__new__(SessionBrowserCoordinator)
        coordinator.transitioning=threading.Event();coordinator.pending=queue.Queue()
        coordinator.owner=Mock(closed=True)
        coordinator.transitioning.set()
        self.assertTrue(coordinator.is_running())
        coordinator.transitioning.clear()
        self.assertFalse(coordinator.is_running())
        coordinator.pending.put(('start','id','token'))
        self.assertTrue(coordinator.is_running())

    def test_stopped_reading_resumes_summary_without_reopening_source(self):
        coordinator=SessionBrowserCoordinator.__new__(SessionBrowserCoordinator)
        coordinator.surface=Mock();coordinator.surface.session.session_id='s'
        harness=coordinator.surface.session.harness
        harness.state.return_value={'phase':'Input','stopped':True}
        coordinator._open=Mock();coordinator.thread=Mock()
        coordinator.start()
        harness.reopen_input.assert_not_called()
        coordinator._open.assert_called_once()
        coordinator.thread.start.assert_called_once()

    def test_complete_inventory_cannot_omit_browser_or_original_suites(self):
        from learning_os.surface.offline_stages import inventory,stage_plan
        basic=inventory();complete=inventory(complete=True)
        for name,ids in basic.items():self.assertEqual(complete[name],ids)
        self.assertIn('session_browser_checks',complete)
        self.assertIn('session_runtime_checks',complete)
        self.assertIn('test_session_sources',complete)
        args=SimpleNamespace(**{k:Path('synthetic') for k in ('hermes_source','hermes_python','hermes_site_packages',
                  'browser_node','browser_node_modules','browser_executable')})
        plan=list(stage_plan(args,complete,complete=True))
        ids=[i for stage in plan for i in stage['expected']]
        self.assertEqual(len(ids),len(set(ids)))
        self.assertEqual([s['name'] for s in plan][-2:],['browser_original','browser_forwarded'])

