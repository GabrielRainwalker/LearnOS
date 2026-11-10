"""Explicit v4 -> v5 extension preserves every historical learner row."""
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.v1_storage import upgrade_learning,validate_learning_schema
from tests.learning_os.domain_integration_fixture import prepared,WRONG


def rows(db):
    tables=[r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'") if r[0]!='metadata']
    return {table:[tuple(r) for r in db.execute('SELECT * FROM '+table+' ORDER BY rowid')] for table in tables}


class LearningSchemaTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-v1-migration-');self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'learning-os.sqlite3'
        self.h,self.package=prepared(self.path)
        self.addCleanup(lambda:self.h.close())
        self.h.save_draft('p','draft-before',{'revision':0,'production':'PERSISTENT_DRAFT','values':{}})
        self.h.submit('a','wrong-before',json.dumps(WRONG))
        self.original=rows(self.h._store.db)

    def test_explicit_upgrade_preserves_all_existing_rows_and_pins(self):
        upgrade_learning(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],5)
        for name,data in self.original.items():self.assertEqual(rows(self.h._store.db)[name],data,name)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_pages').fetchone()[0],0)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_spans').fetchone()[0],0)
        self.assertEqual(self.h._store.db.execute('SELECT pdf_page,start,end FROM source_delivery_exposures').fetchall()[0][0],25)
        self.assertTrue(self.h.answer_exposed('a'))
        self.assertFalse(self.h.answer_exposed('p'))
        self.assertEqual(self.h.draft('p')['production'],'PERSISTENT_DRAFT')
        validate_learning_schema(self.h._store.db)

    def test_interruptions_rollback_schema_metadata_and_all_rows(self):
        from learning_os.ingestion.storage import _signature
        original_schema=_signature(self.h._store.db)
        for stage in ('validated','tables','exposures','marker','version'):
            def crash(current):
                if current==stage:raise RuntimeError('synthetic interruption')
            with patch('learning_os.ingestion.v1_storage.checkpoint',side_effect=crash):
                with self.assertRaises(RuntimeError):upgrade_learning(self.h._store)
            self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],4)
            self.assertEqual(_signature(self.h._store.db),original_schema)
            self.assertEqual(rows(self.h._store.db),self.original)
        upgrade_learning(self.h._store)

    def test_opening_v4_does_not_upgrade_and_v5_restart_does_not_recreate(self):
        self.h.close();self.h=Harness(self.path)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],4)
        upgrade_learning(self.h._store);before=rows(self.h._store.db)
        self.h.close();self.h=Harness(self.path)
        self.assertEqual(rows(self.h._store.db),before)
        self.assertEqual(self.h.quantities('a'),('total_matches',))
        self.assertEqual(self.h.quantities('p'),('dhkl_nm','theta_deg','two_theta_deg'))

    def test_duplicate_upgrade_is_idempotent(self):
        upgrade_learning(self.h._store);before=rows(self.h._store.db)
        upgrade_learning(self.h._store)
        self.assertEqual(rows(self.h._store.db),before)

    def test_incompatible_versions_and_active_transactions_are_refused(self):
        db=self.h._store.db
        for version in (3,6,99):
            db.execute('UPDATE metadata SET version=?',(version,))
            with self.assertRaises(RuntimeError):upgrade_learning(self.h._store)
        db.execute('UPDATE metadata SET version=4')
        db.execute('BEGIN IMMEDIATE')
        try:
            with self.assertRaises(RuntimeError):upgrade_learning(self.h._store)
        finally:db.rollback()
        self.assertEqual(rows(db),self.original)

    def test_corrupted_v4_or_v5_schema_is_not_repaired(self):
        db=self.h._store.db;db.execute('CREATE TABLE unexpected(x)')
        with self.assertRaises(RuntimeError):upgrade_learning(self.h._store)
        db.execute('DROP TABLE unexpected');upgrade_learning(self.h._store)
        db.execute('DROP TRIGGER source_span_no_delete')
        with self.assertRaises(RuntimeError):validate_learning_schema(db)
        self.h.close()
        with self.assertRaises(RuntimeError):Harness(self.path)

    def test_immutable_extension_marker_cannot_be_downgraded(self):
        upgrade_learning(self.h._store);db=self.h._store.db
        for statement in ('UPDATE learning_extension SET ddl_hash="forged"','DELETE FROM learning_extension'):
            with self.assertRaises(sqlite3.IntegrityError):db.execute(statement)

    def test_existing_closed_boundary_and_attempt_rules_still_apply(self):
        upgrade_learning(self.h._store)
        before=self.h.attempts('a')
        self.assertEqual(self.h.complete_choices('a'),['stop','hint:H1'])
        with self.assertRaises(ValueError):self.h.start_closed('a','forged',_ClosureProof('not-a-proof'))
        self.assertEqual(self.h.attempts('a'),before)
        self.assertEqual(self.h.state('a')['slots'],{})

    def test_reference_cache_holds_no_connections_and_does_not_cache_actual_schema(self):
        from learning_os.ingestion.storage import _expected_signature
        upgrade_learning(self.h._store)
        reference=_expected_signature(5)
        self.assertIsInstance(reference,tuple)
        with patch('sqlite3.connect',side_effect=AssertionError('no repeated reference database')):
            self.assertIs(_expected_signature(5),reference)
            validate_learning_schema(self.h._store.db)
            self.h._store.db.execute('DROP TRIGGER source_span_no_delete')
            with self.assertRaises(RuntimeError):validate_learning_schema(self.h._store.db)

    def test_changed_reference_ddl_does_not_reuse_a_cached_signature(self):
        from learning_os.ingestion.storage import _expected_signature
        from learning_os.ingestion import v1_storage
        upgrade_learning(self.h._store);before=_expected_signature(5)
        changed=v1_storage.SCHEMA.replace('page_label TEXT NOT NULL','page_label TEXT NOT NULL,synthetic INTEGER')
        with patch.object(v1_storage,'SCHEMA',changed):
            self.assertNotEqual(_expected_signature(5),before)
            with self.assertRaises(RuntimeError):validate_learning_schema(self.h._store.db)
        self.assertEqual(_expected_signature(5),before)


if __name__=='__main__':unittest.main()
