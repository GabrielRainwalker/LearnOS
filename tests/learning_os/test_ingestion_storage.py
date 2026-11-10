import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.harness.store import Store
from learning_os.ingestion.storage import upgrade


class IngestionMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)/'core.db'
        self.store = Store(self.path)
        self.addCleanup(lambda: self.store.close())

    def test_opt_in_and_restart_idempotency(self):
        self.assertEqual(self.store.db.execute('SELECT version FROM metadata').fetchone()[0], 2)
        upgrade(self.store); upgrade(self.store)
        self.store.close(); self.store = Store(self.path)
        self.assertEqual(self.store.db.execute('SELECT version FROM metadata').fetchone()[0], 3)
        self.assertEqual(self.store.db.execute('PRAGMA foreign_key_check').fetchall(), [])

    def test_each_interruption_rolls_back(self):
        for stage in ('tables', 'triggers', 'version'):
            def fail(current):
                if current == stage: raise RuntimeError('interrupted')
            with patch('learning_os.ingestion.storage.checkpoint', side_effect=fail):
                with self.assertRaises(RuntimeError): upgrade(self.store)
            self.assertEqual(self.store.db.execute('SELECT version FROM metadata').fetchone()[0], 2)
            self.assertIsNone(self.store.db.execute("SELECT name FROM sqlite_master WHERE name='source_documents'").fetchone())

    def test_existing_state_is_preserved(self):
        from learning_os.harness.policy import Harness
        from learning_os.harness.contracts import ponder_target
        h = Harness(self.path)
        try:
            h.begin(ponder_target(), 'legacy')
            h.submit('legacy', 'one', '{"production":"d = pending","values":{}}')
            before = h.attempts('legacy')
            upgrade(h._store)
            self.assertEqual(h.attempts('legacy'), before)
            self.assertEqual(h.state('legacy')['slots'], {})
        finally: h.close()

    def test_unknown_version_refused(self):
        self.store.db.execute('UPDATE metadata SET version=4')
        with self.assertRaises(RuntimeError): Store(self.path)

    def test_failed_runtime_initialization_does_not_open_ledger(self):
        from learning_os.surface.live_transport import MockForwardingRuntime,MockTarget
        with patch('learning_os.surface.live_transport.installed_sanitizer',side_effect=PermissionError('blocked')):
            with patch('learning_os.surface.live_transport.UsageLedger') as ledger:
                target=MockTarget('https://127.0.0.1:1234/v1',Path(self.temp.name)/'mock-ca.pem')
                with self.assertRaises(PermissionError): MockForwardingRuntime('source','python','deps',target,self.path)
                ledger.assert_not_called()
