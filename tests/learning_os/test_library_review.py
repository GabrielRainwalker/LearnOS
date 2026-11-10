"""Private human selection/review cannot start or approve study implicitly."""
import json
import unittest
from unittest.mock import Mock

from tests.learning_os import test_source_library as fixture
from learning_os.surface.library_review import SourceIntake,LibraryReview
from learning_os.surface.server import LocalSurface,_AcceptancePermit,_OfflineSessionPermit
from learning_os.ingestion import library


class LibraryReviewTests(unittest.TestCase):
    setUpClass=classmethod(fixture.SourceLibraryTests.setUpClass.__func__)
    setUp=fixture.SourceLibraryTests.setUp
    spans_for=fixture.SourceLibraryTests.spans_for
    draft=fixture.SourceLibraryTests.draft
    approve=fixture.SourceLibraryTests.approve

    def intake(self):
        value=SourceIntake(self.h._store.db.execute('PRAGMA database_list').fetchone()[2],Mock(),self.page)
        self.addCleanup(value.close);return value

    def payload(self,intake):
        snapshot=intake.snapshot();text=snapshot['text']
        def span(part):
            start=text.index(part);return [start,start+len(part)]
        return {'page':snapshot['page'],'spans':{'statement':span('EXERCISE: Add 3 and 8 counters.'),
            'reading':[],'solutions':[span('SOLUTION: 11 counters.')]},'domain_spec':fixture.spec(),
            'translation':'Some 3 e 8 contadores.','printed_page':None,'version':1,'translation_version':1}

    def test_selection_is_pending_and_review_closure_is_a_separate_gate(self):
        intake=self.intake();body=self.payload(intake)
        result=intake.operate(intake.request_id,'prepare',json.dumps(body));key=result['package_hash']
        self.assertTrue(intake.done.is_set());self.assertTrue(intake.revoked)
        with self.assertRaises(ValueError):intake.snapshot()
        with self.assertRaises(ValueError):intake.operate(intake.request_id,'prepare',json.dumps(body))
        with self.assertRaises(ValueError):library.library_package(self.h._store,key)
        review=LibraryReview(self.h._store.db.execute('PRAGMA database_list').fetchone()[2],Mock(),key);self.addCleanup(review.close)
        public=review.snapshot()
        self.assertNotIn('SOLUTION',json.dumps(public));self.assertNotIn('total =',json.dumps(public))
        self.assertEqual(public['domain_review']['hint_levels'],['H1'])
        self.assertEqual(public['domain_review']['public_parameters']['operands'],[3,8])
        with self.assertRaises(ValueError):review.operate(review.request_id,'approve',json.dumps({'package_hash':key}))
        review.operate(review.request_id,'approve',json.dumps({'package_hash':key,'translation_reviewed':True,'parameters_reviewed':True}))
        library.library_package(self.h._store,key)
        with self.assertRaises(ValueError):self.h.begin_library('new',key)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM attempts').fetchone()[0],0)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],1)

    def test_invalid_or_forged_selection_cannot_approve_or_expand_the_domain(self):
        intake=self.intake();body=self.payload(intake)
        bad=[{**body,'approved':True},{**body,'page':{**body['page'],'page_hash':'0'*64}},
             {**body,'spans':{**body['spans'],'statement':[True,10]}},
             {**body,'domain_spec':{**body['domain_spec'],'execute':'print(1)'}},
             {**body,'domain_spec':{**body['domain_spec'],'domain_id':'untrusted-code'}}]
        for value in bad:
            with self.subTest(value=list(value)):
                with self.assertRaises(ValueError):intake.operate(intake.request_id,'prepare',json.dumps(value))
        with self.assertRaises(ValueError):intake.operate('stale','prepare',json.dumps(body))
        with self.assertRaises(ValueError):intake.operate(intake.request_id,'approve',json.dumps(body))
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM exercise_packages').fetchone()[0],0)

    def test_private_surface_requires_exact_actor_and_owned_runtime_in_production(self):
        intake=self.intake()
        with self.assertRaises(RuntimeError):LocalSurface(intake,_OfflineSessionPermit({}))
        surface=LocalSurface(intake,_AcceptancePermit())
        self.addCleanup(surface.server.server_close)
        self.assertIn(b'intake-original',surface.page);self.assertNotIn(b'SOLUTION: 11',surface.page)
        class Forged(SourceIntake):pass
        fake=object.__new__(Forged);fake.__dict__.update(intake.__dict__)
        with self.assertRaises(RuntimeError):LocalSurface(fake,_AcceptancePermit())


if __name__=='__main__':unittest.main()
