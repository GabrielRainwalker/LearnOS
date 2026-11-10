"""Pre-package private delivery is durable, scoped and never source approval."""
import sqlite3
import unittest
from unittest.mock import patch

from tests.learning_os import test_source_library as fixture
from learning_os.ingestion import source_pages as pages
from learning_os.ingestion import library
from learning_os.harness.exercise_catalog import exposure_kinds


class SourceAccessTests(unittest.TestCase):
    setUpClass=classmethod(fixture.SourceLibraryTests.setUpClass.__func__)
    setUp=fixture.SourceLibraryTests.setUp
    spans_for=fixture.SourceLibraryTests.spans_for
    draft=fixture.SourceLibraryTests.draft
    approve=fixture.SourceLibraryTests.approve

    def test_page_access_commits_before_delivery_even_without_a_package(self):
        ref=pages.register_page(self.h._store,self.page)
        original=pages.page_record
        def checked(store,record):
            if not store.db.in_transaction:
                self.assertEqual(store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],1)
            return original(store,record)
        with patch.object(pages,'page_record',side_effect=checked):
            result=pages.view_page(self.h._store,ref,'private-intake')
        self.assertIn('SOLUTION: 11',result['text'])
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM package_reviews').fetchone()[0],0)
        key=self.draft();self.approve(key)
        self.assertIn('answer_page',exposure_kinds(self.h._store,'synthetic-example'))

    def test_replay_is_idempotent_conflict_is_refused_and_log_is_immutable(self):
        ref=pages.register_page(self.h._store,self.page)
        pages.view_page(self.h._store,ref,'same');pages.view_page(self.h._store,ref,'same')
        other=pages.register_page(self.h._store,self.other_page)
        with self.assertRaises(pages.SourceError):pages.view_page(self.h._store,other,'same')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],1)
        for sql in ('DELETE FROM source_access_log',"UPDATE source_access_log SET kind='statement'"):
            with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute(sql)

    def test_changed_source_cannot_be_delivered_and_failed_record_cannot_return_bytes(self):
        ref=pages.register_page(self.h._store,self.page)
        with patch.object(pages,'verify_document',side_effect=pages.SourceError('source_identity_changed')):
            with self.assertRaises(pages.SourceError):pages.view_page(self.h._store,ref,'changed')
        self.h._store.db.execute("CREATE TRIGGER synthetic_failure BEFORE INSERT ON source_access_log BEGIN SELECT RAISE(ABORT,'blocked'); END")
        with self.assertRaises((sqlite3.Error,RuntimeError)):
            pages.view_page(self.h._store,ref,'failed')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],0)

    def test_page_history_survives_restart_and_cannot_be_lost_by_challenge_alias(self):
        ref=pages.register_page(self.h._store,self.page);pages.view_page(self.h._store,ref,'seen')
        key=self.draft();self.approve(key)
        path=self.h._store.db.execute('PRAGMA database_list').fetchone()[2]
        self.h.close();from learning_os.harness.policy import Harness
        self.h=Harness(path)
        spans=self.spans_for(self.other_page)
        alias={**fixture.spec(),'logical_id':'new-label'}
        key=library.draft_exercise(self.h._store,spans,alias,'Tradução','2');self.approve(key)
        self.assertIn('answer_page',exposure_kinds(self.h._store,'new-label'))
        other=library.draft_exercise(self.h._store,self.spans_for(self.other_page,unrelated=True),
            {**fixture.spec(operands=[2,4]),'logical_id':'different-question'},'Some 2 e 4.','2');self.approve(other)
        self.assertNotIn('answer_page',exposure_kinds(self.h._store,'different-question'))

    def test_original_page_and_private_review_cannot_reopen_a_paused_closed_attempt(self):
        from learning_os.harness.session_lifecycle import _ClosureProof
        from learning_os.surface.library_review import LibraryReview
        from unittest.mock import Mock
        key=self.draft();self.approve(key);self.h.begin_library('closed',key)
        token=self.h.revoke_source('closed','close');self.h.start_closed('closed','close',_ClosureProof(token))
        before=self.h.attempts('closed');ref=pages.register_page(self.h._store,self.page)
        with self.assertRaises(pages.SourceError):pages.view_page(self.h._store,ref,'private-reopen')
        review=LibraryReview(self.h._store.db.execute('PRAGMA database_list').fetchone()[2],Mock(),key);self.addCleanup(review.close)
        with self.assertRaises(pages.SourceError):review.snapshot()
        with self.assertRaises(pages.SourceError):review.operate(review.request_id,'answer_page')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],0)
        self.assertEqual(self.h.attempts('closed'),before)


if __name__=='__main__':unittest.main()
