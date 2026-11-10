"""Failure diagnostics and real SQLite cleanup; no fake agent loop."""
import json
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tests.learning_os.surface_browser_runner import run_browser, run_browser_child, BrowserCheckFailure


class BrowserRunnerTests(unittest.TestCase):
    def test_nonzero_child_retains_stderr_stdout_and_exit_code(self):
        with tempfile.TemporaryDirectory() as folder, patch('tests.learning_os.surface_browser_runner.subprocess.run',
                return_value=subprocess.CompletedProcess([], 1, 'partial checks', 'locator.click: Timeout 30000ms exceeded')):
            with self.assertRaises(BrowserCheckFailure) as error:
                run_browser_child('node', 'surface_browser_checks.cjs', 'spec', folder, phase='first')
            self.assertEqual(error.exception.diagnostics['exit_code'], 1)
            self.assertEqual(error.exception.diagnostics['stdout'], 'partial checks')
            self.assertIn('locator.click', error.exception.diagnostics['stderr'])

    def test_timeout_retains_partial_bytes_and_stays_failed(self):
        with tempfile.TemporaryDirectory() as folder, patch('tests.learning_os.surface_browser_runner.subprocess.run',
                side_effect=subprocess.TimeoutExpired(['node'], 90, output=b'partial', stderr=b'blocked')):
            with self.assertRaises(BrowserCheckFailure) as error:
                run_browser_child('node', 'surface_browser_checks.cjs', 'spec', folder, phase='first')
            self.assertEqual(error.exception.diagnostics['timeout_seconds'], 90)
            self.assertIsNone(error.exception.diagnostics['exit_code'])
            self.assertEqual(error.exception.diagnostics['stderr'], 'blocked')

    def test_invalid_or_partial_success_report_cannot_pass(self):
        for text in ('{', '{}', '{"failures":0}', '{"failures":1}', '{"failures":0,"browser_checks":28,"checks":[]}'):
            with tempfile.TemporaryDirectory() as folder, patch('tests.learning_os.surface_browser_runner.subprocess.run',
                    return_value=subprocess.CompletedProcess([], 0, text, '')):
                with self.assertRaises(BrowserCheckFailure):
                    run_browser_child('node', 'surface_browser_checks.cjs', 'spec', folder, phase='first')

    def test_runtime_ledger_closes_before_temp_cleanup_on_renderer_failure(self):
        runtimes = []
        class Ledger:
            def __init__(self, journal):
                self.path = journal
                self.db = sqlite3.connect(journal)
                self.db.execute('CREATE TABLE held(id INTEGER)')
                self.closed = False
            def close(self):
                self.db.close()
                self.closed = True
        def factory(_source, _python, _dependencies, journal):
            runtime = Ledger(journal)
            runtimes.append(runtime)
            return runtime
        with patch('tests.learning_os.surface_browser_runner.subprocess.run', return_value=subprocess.CompletedProcess([], 1, '', 'frame timeout')):
            with self.assertRaisesRegex(BrowserCheckFailure, 'frame timeout'):
                run_browser('source', 'python', 'deps', 'node', 'modules', 'edge', runtime_factory=factory)
        self.assertTrue(runtimes[0].closed)
        self.assertFalse(runtimes[0].path.parent.exists())

    def test_runtime_ledger_closes_on_browser_phase_failure_without_masking(self):
        runtimes = []
        class Ledger:
            calls = 0
            def __init__(self, journal):
                self.path = journal
                self.db = sqlite3.connect(journal)
                self.closed = False
            def close(self):
                self.db.close()
                self.closed = True
        def factory(_source, _python, _dependencies, journal):
            runtime = Ledger(journal)
            runtimes.append(runtime)
            return runtime
        renderer = json.dumps({'renderer_checks': 6, 'checks': ['frame'] * 6, 'failures': 0})
        with patch('tests.learning_os.surface_browser_runner.subprocess.run', side_effect=[subprocess.CompletedProcess([], 0, renderer, ''),
                  subprocess.CompletedProcess([], 1, '', 'failed_browser_check')]):
            with self.assertRaisesRegex(BrowserCheckFailure, 'failed_browser_check'):
                run_browser('source', 'python', 'deps', 'node', 'modules', 'edge', runtime_factory=factory)
        self.assertTrue(runtimes[0].closed)
        self.assertFalse(runtimes[0].path.parent.exists())
