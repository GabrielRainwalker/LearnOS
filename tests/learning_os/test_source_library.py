"""Reviewed exercises bind immutable source spans, translations and trusted code."""
import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.storage import upgrade,upgrade_catalog
from learning_os.ingestion.v1_storage import upgrade_learning
from learning_os.ingestion.source_pages import extract_selected_page,register_page,register_span
from learning_os.ingestion.library import (draft_exercise,library_package,approve_exercise,
    review_view,reading_view,private_view,SourceError)
from tests.learning_os.test_extended_packs import spec
from tests.learning_os.test_source_pages import POPPLER


class SourceLibraryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from reportlab.pdfgen import canvas
        cls.home=tempfile.TemporaryDirectory(prefix='learning-os-library-document-');cls.addClassCleanup(cls.home.cleanup)
        cls.path=Path(cls.home.name)/'synthetic-library.pdf'
        output=io.BytesIO();c=canvas.Canvas(output)
        for page in range(1,3):
            for y,text in ((740,'EXERCISE: Add 3 and 8 counters.'),(710,'READING: Addition combines groups.'),
                           (680,'SOLUTION: 11 counters.'),(650,'UNRELATED: Add 2 and 4 counters.'),
                           (620,'UNRELATED SOLUTION: 6 counters.')):
                c.drawString(20,y,text)
            c.showPage()
        for y,text in ((740,'EXERCISE: Predict total after each update without running the code.'),
                       (710,'total = 2'),(690,'for increment in [3, 4]:'),(670,'    total = total + increment'),
                       (640,'READING: Track assignments in order.'),(610,'SOLUTION: 5, 9')):
            c.drawString(20,y,text)
        c.showPage()
        for y,text in ((740,'EXERCISE: Constant speed 3 m/s for 4 s. Find distance in metres.'),
                       (710,'READING: Relate distance, constant speed and elapsed time.'),(680,'SOLUTION: 12 m')):
            c.drawString(20,y,text)
        c.showPage()
        c.save();data=output.getvalue();cls.path.write_bytes(data);cls.sha=hashlib.sha256(data).hexdigest()
        cls.page=extract_selected_page(cls.path,POPPLER,cls.sha,1)
        cls.other_page=extract_selected_page(cls.path,POPPLER,cls.sha,2)
        cls.program_page=extract_selected_page(cls.path,POPPLER,cls.sha,3)
        cls.physics_page=extract_selected_page(cls.path,POPPLER,cls.sha,4)

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix=getattr(self,'state_prefix','learning-os-library-state-'));self.addCleanup(self.temp.cleanup)
        self.h=Harness(Path(self.temp.name)/'learning-os.sqlite3');self.addCleanup(lambda:self.h.close())
        self.h.begin_complete('p');upgrade(self.h._store);upgrade_catalog(self.h._store);upgrade_learning(self.h._store)
        self.spans=self.spans_for(self.page)

    def spans_for(self,page,*,unrelated=False):
        reference=register_page(self.h._store,page);text=page.metadata['text']
        def span(kind,line):
            start=text.index(line);return register_span(self.h._store,reference,kind,start,start+len(line))
        return {'statement':span('statement','UNRELATED: Add 2 and 4 counters.' if unrelated else 'EXERCISE: Add 3 and 8 counters.'),
            'reading':[span('reading','READING: Addition combines groups.')],
            'solutions':[span('solution','UNRELATED SOLUTION: 6 counters.' if unrelated else 'SOLUTION: 11 counters.')]}

    def draft(self,**kwargs):
        return draft_exercise(self.h._store,self.spans,spec(),
            'Some 3 e 8 contadores.','1',**kwargs)

    def approve(self,key):
        approve_exercise(self.h._store,key,key,'local_owner')
        from learning_os.ingestion.catalog import close_review
        close_review(self.h._store,key,_ClosureProof('review-to-reading'))

    def test_pending_package_is_unavailable_and_has_exact_verbatim_provenance(self):
        key=self.draft()
        data=review_view(self.h._store,key)
        self.assertEqual(data['original'],'EXERCISE: Add 3 and 8 counters.')
        self.assertEqual(data['translation'],'Some 3 e 8 contadores.')
        self.assertEqual(data['locator']['pdf_page'],1)
        self.assertEqual(data['printed_page'],'1')
        self.assertEqual(data['readings'][0]['original'],'READING: Addition combines groups.')
        with self.assertRaises(SourceError):library_package(self.h._store,key)
        from learning_os.harness.exercise_catalog import entries
        item=next(i for i in entries(self.h._store) if i['logical_id']=='synthetic-example')
        self.assertFalse(item['source_authorized'])
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM attempts').fetchone()[0],0)

    def test_approval_is_hash_bound_and_separate_from_context_closure(self):
        key=self.draft()
        with self.assertRaises(SourceError):approve_exercise(self.h._store,key,'stale','local_owner')
        approve_exercise(self.h._store,key,key,'local_owner')
        from learning_os.harness.exercise_catalog import entries
        self.assertFalse(next(i for i in entries(self.h._store) if i['logical_id']=='synthetic-example')['source_authorized'])
        self.approve(key)
        self.assertTrue(next(i for i in entries(self.h._store) if i['logical_id']=='synthetic-example')['source_authorized'])

    def test_approved_reading_has_no_solution_and_original_is_not_translation(self):
        key=self.draft();self.approve(key)
        reading=reading_view(self.h._store,key,'read')
        self.assertIn('EXERCISE',reading['evidence'][0]['verbatim'])
        self.assertIn('Addition combines groups',reading['evidence'][1]['verbatim'])
        self.assertEqual(reading['translation'],'Some 3 e 8 contadores.')
        self.assertNotIn('SOLUTION',json.dumps(reading))
        self.assertNotIn('11 counters',json.dumps(reading))
        self.assertEqual(self.h._store.db.execute('SELECT kind FROM answer_exposures').fetchall()[0][0],'statement')

    def test_answer_exposure_is_committed_before_any_private_content_is_returned(self):
        key=self.draft()
        data=private_view(self.h._store,key,'worked_solution','private')
        self.assertIn('SOLUTION: 11',data)
        self.assertEqual(self.h._store.db.execute('SELECT kind FROM answer_exposures').fetchone()[0],'worked_solution')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_delivery_exposures').fetchone()[0],1)

    def test_translation_corrections_are_new_versioned_derived_records(self):
        key=self.draft();self.approve(key)
        other=draft_exercise(self.h._store,self.spans,spec(),'Some os dois grupos de contadores.','1',version=2,translation_version=2)
        self.assertNotEqual(key,other)
        self.assertEqual(review_view(self.h._store,key)['translation'],'Some 3 e 8 contadores.')
        self.assertEqual(review_view(self.h._store,other)['translation'],'Some os dois grupos de contadores.')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_derivations').fetchone()[0],2)
        for sql in ("UPDATE source_derivations SET text='forged' WHERE package_hash=?",'DELETE FROM exercise_packages WHERE hash=?'):
            with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute(sql,(key,))

    def test_overlapping_solution_and_statement_cannot_be_approved(self):
        bad={**self.spans,'solutions':[self.spans['statement']]}
        with self.assertRaises(SourceError):draft_exercise(self.h._store,bad,spec(),'Tradução','1')

    def test_duplicate_or_conflicting_package_versions_do_not_overwrite(self):
        key=self.draft();self.assertEqual(key,self.draft())
        with self.assertRaises(SourceError):draft_exercise(self.h._store,self.spans,spec(),'Outra tradução','1')
        self.assertEqual(review_view(self.h._store,key)['translation'],'Some 3 e 8 contadores.')

    def test_restart_preserves_review_and_immutable_catalog_without_activating_session(self):
        key=self.draft();self.approve(key);path=self.h._store.db.execute('PRAGMA database_list').fetchone()[2]
        self.h.close();self.h=Harness(path)
        self.assertEqual(library_package(self.h._store,key)['source_hash'],self.sha)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM exercises').fetchone()[0],1)

    def test_original_page_exposure_applies_to_future_packages_on_that_page(self):
        key=self.draft();private_view(self.h._store,key,'answer_page','original-page')
        other_spec={**spec(operands=[2,4]),'logical_id':'other-question'}
        other=draft_exercise(self.h._store,self.spans_for(self.page,unrelated=True),other_spec,'Some 2 e 4 contadores.','1')
        self.approve(other)
        from learning_os.harness.exercise_catalog import exposure_kinds
        self.assertIn('answer_page',exposure_kinds(self.h._store,'other-question'))

    def test_other_page_and_other_challenge_do_not_inherit_unrelated_exposure(self):
        key=self.draft();private_view(self.h._store,key,'answer_page','original-page')
        spans=self.spans_for(self.other_page,unrelated=True)
        other_spec={**spec(operands=[2,4]),'logical_id':'other-page-question'}
        other=draft_exercise(self.h._store,spans,other_spec,'Some 2 e 4 contadores.','2')
        self.approve(other)
        from learning_os.harness.exercise_catalog import exposure_kinds
        self.assertNotIn('answer_page',exposure_kinds(self.h._store,'other-page-question'))

    def test_renaming_same_challenge_cannot_erase_answer_exposure(self):
        key=self.draft();private_view(self.h._store,key,'worked_solution','solution')
        spans=self.spans_for(self.other_page)
        alias={**spec(),'logical_id':'renamed-question'}
        other=draft_exercise(self.h._store,spans,alias,'Tradução','2');self.approve(other)
        from learning_os.harness.exercise_catalog import exposure_kinds
        self.assertIn('worked_solution',exposure_kinds(self.h._store,'renamed-question'))


if __name__=='__main__':unittest.main()
