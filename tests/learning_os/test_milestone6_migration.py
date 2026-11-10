"""Migrate copies of synthetic v3 progress, never the real learner database."""
import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from tests.learning_os.domain_integration_fixture import prepared
from tests.learning_os.test_multi_exercise_storage import rows,row_digest
from learning_os.harness.policy import Harness
from learning_os.ingestion.storage import upgrade_catalog


class MigrationCopyTests(unittest.TestCase):
    def copied(self,home):
        source=home/'synthetic-v3.db';copy=home/'temporary-copy.db'
        with patch('tests.learning_os.domain_integration_fixture.upgrade_catalog'):
            h,_=prepared(source)
        try:
            h.save_draft('a','saved',{'revision':0,'production':'SYNTHETIC progress','values':{}})
            with sqlite3.connect(copy) as target:h._store.db.backup(target)
            target.close()
        finally:h.close()
        return source,copy,hashlib.sha256(source.read_bytes()).hexdigest()

    def test_copy_migrates_preserving_attempts_drafts_and_exposure(self):
        with tempfile.TemporaryDirectory() as root:
            source,copy,digest=self.copied(Path(root));h=Harness(copy)
            try:
                before={s:(h.attempts(s),h.draft(s),h.answer_exposed(s)) for s in ('p','a')}
                upgrade_catalog(h._store);h.close();h=Harness(copy)
                self.assertEqual(before,{s:(h.attempts(s),h.draft(s),h.answer_exposed(s)) for s in ('p','a')})
                self.assertTrue(h.answer_exposed('a'));self.assertEqual(h.state('a')['slots'],{})
                self.assertEqual(h._store.db.execute('SELECT version FROM metadata').fetchone()[0],4)
            finally:h.close()
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(),digest)

    def test_copy_interrupted_migration_rolls_back_and_can_restart(self):
        with tempfile.TemporaryDirectory() as root:
            source,copy,digest=self.copied(Path(root));h=Harness(copy)
            try:
                before=row_digest(rows(h._store.db))
                def fail(stage):
                    if stage=='exposures':raise RuntimeError('SYNTHETIC interruption')
                with patch('learning_os.ingestion.storage.catalog_checkpoint',side_effect=fail):
                    with self.assertRaises(RuntimeError):upgrade_catalog(h._store)
                self.assertEqual(row_digest(rows(h._store.db)),before)
                h.close();h=Harness(copy);upgrade_catalog(h._store)
                self.assertTrue(h.answer_exposed('a'))
            finally:h.close()
            self.assertEqual(hashlib.sha256(source.read_bytes()).hexdigest(),digest)
