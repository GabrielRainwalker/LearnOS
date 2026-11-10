"""New verified practice is a labeled derivation, never a rewritten PDF item."""
import json
import unittest
from tests.learning_os import test_source_library as fixture
from learning_os.ingestion import library,derived_practice as derived
from learning_os.harness.session_lifecycle import _ClosureProof


class DerivedPracticeTests(unittest.TestCase):
    setUpClass=classmethod(fixture.SourceLibraryTests.setUpClass.__func__)
    setUp=fixture.SourceLibraryTests.setUp
    spans_for=fixture.SourceLibraryTests.spans_for
    draft=fixture.SourceLibraryTests.draft
    approve=fixture.SourceLibraryTests.approve

    def prepare(self,parameters=None,logical='new-practice'):
        parent=self.draft();self.approve(parent)
        key=derived.draft(self.h._store,parent,logical,parameters or {'operands':[4,9]},'fluente')
        return parent,key

    def ready(self,key):
        library.approve_exercise(self.h._store,key,key,'local_owner')
        from learning_os.ingestion.catalog import close_review
        close_review(self.h._store,key,_ClosureProof('review-to-reading'))

    def test_derived_statement_and_original_source_are_immutable_distinct_layers(self):
        parent,key=self.prepare()
        value=library.library_package(self.h._store,key,approved=False)
        self.assertEqual(value['schema'],'reviewed-derived-practice-v1')
        self.assertEqual(value['derivation']['parent_package'],parent)
        self.assertIn('4 e 9',value['derivation']['statement'])
        self.assertNotIn('13',value['derivation']['statement'])
        self.assertEqual(library.review_view(self.h._store,parent)['original'],'EXERCISE: Add 3 and 8 counters.')
        with self.assertRaises(ValueError):self.h.begin_library('new',key)
        library.approve_exercise(self.h._store,key,key,'local_owner')
        with self.assertRaises(ValueError):self.h.begin_library('new',key)
        self.ready(key);self.h.begin_library('new',key)
        source=self.h.source_view('new')
        self.assertIn('4 e 9',source['derived_statement'])
        self.assertIn('Add 3 and 8',source['evidence'][0]['verbatim'])
        self.assertIn('referência',source['source']['label'])

    def test_parent_answer_exposure_is_preserved_without_forging_exposure_of_a_new_item(self):
        parent,key=self.prepare();library.private_view(self.h._store,parent,'answer_page','parent-view')
        self.h.begin_library('parent',parent)
        self.assertTrue(self.h.answer_exposed('parent'))
        self.ready(key);self.h.begin_library('new',key)
        self.assertFalse(self.h.answer_exposed('new'))
        token=self.h.revoke_source('new','close');self.h.start_closed('new','close',_ClosureProof(token))
        result=self.h.submit('new','independent',json.dumps({'production':'4+9=13','values':{'total':'13'}}))
        self.assertTrue(result['eligible']);self.assertEqual(set(self.h.state('new')['slots']),{'closed_production'})
        self.assertFalse(self.h.state('new')['mastered']);self.assertTrue(self.h.answer_exposed('parent'))
        self.assertEqual(self.h._store.db.execute("SELECT kind FROM answer_exposures WHERE request_id='parent-view'").fetchone()[0],'answer_page')

    def test_renaming_or_reordering_parent_operands_is_not_a_new_task(self):
        parent=self.draft();self.approve(parent)
        for parameters in ({'operands':[3,8]},{'operands':[8,3]},{'operands':[4,9],'answer':13}):
            with self.assertRaises(ValueError):derived.draft(self.h._store,parent,'alias',parameters,'fluente')

    def test_same_generated_challenge_cannot_erase_assistance(self):
        parent,key=self.prepare();self.ready(key);self.h.begin_library('first',key)
        token=self.h.revoke_source('first','close');self.h.start_closed('first','close',_ClosureProof(token))
        self.h.submit('first','incorrect',json.dumps({'production':'4+9=12','values':{'total':'12'}}))
        self.h.propose('first','h1',{'phase':'Diagnose','action_kind':'hint','hint_level':'H1',
            'source_visibility':'hidden','diagnosis':'sem_execucao','instruction':self.h.canonical('first','hint','H1')})
        alias=derived.draft(self.h._store,parent,'another-label',{'operands':[9,4]},'fluente')
        self.ready(alias);self.h.begin_library('alias',alias)
        token=self.h.revoke_source('alias','close');self.h.start_closed('alias','close',_ClosureProof(token))
        result=self.h.submit('alias','correct',json.dumps({'production':'9+4=13','values':{'total':'13'}}))
        self.assertFalse(result['eligible']);self.assertEqual(self.h.state('alias')['slots'],{})

    def test_no_private_solution_is_substituted_from_the_parent(self):
        parent,key=self.prepare();self.ready(key)
        for kind in ('answer_page','worked_solution'):
            with self.assertRaises(ValueError):library.private_view(self.h._store,key,kind,'private-'+kind)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM answer_exposures WHERE package_hash=?',(key,)).fetchone()[0],0)

    def test_closed_practice_also_revokes_its_reference_in_private_administration(self):
        parent,key=self.prepare();self.ready(key);self.h.begin_library('new',key)
        token=self.h.revoke_source('new','close');self.h.start_closed('new','close',_ClosureProof(token))
        from learning_os.ingestion.grounding import require_admin_reading
        with self.assertRaises(ValueError):require_admin_reading(self.h._store,parent)
        with self.assertRaises(ValueError):library.reading_view(self.h._store,parent,'reopen-reference')
        from learning_os.surface.derived_review import DerivedReview
        from unittest.mock import Mock
        review=DerivedReview(self.h._store.db.execute('PRAGMA database_list').fetchone()[2],Mock(),key);self.addCleanup(review.close)
        with self.assertRaises(ValueError):review.snapshot()

    def test_revoked_reference_blocks_descendant_without_resetting_historical_metadata(self):
        parent,key=self.prepare();self.ready(key)
        self.h._store.db.execute('UPDATE exercise_packages SET revoked=1 WHERE hash=?',(parent,))
        from learning_os.harness.exercise_catalog import entries
        entry=next(e for e in entries(self.h._store) if e['package_hash']==key)
        self.assertFalse(entry['source_authorized'])
        with self.assertRaises(ValueError):self.h.begin_library('new',key)
        with self.assertRaises(ValueError):library.library_package(self.h._store,key)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM package_reviews').fetchone()[0],2)


if __name__=='__main__':unittest.main()
