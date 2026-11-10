"""Actual unaided submissions, never inserted slot fixtures, authorize review."""
import json
import unittest
from unittest.mock import patch
from datetime import datetime,timedelta,timezone
from tests.learning_os import test_source_library as fixture
from learning_os.ingestion import library,derived_practice
from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof


def answer(a,b):return json.dumps({'production':f'{a}+{b}={a+b}','values':{'total':str(a+b)}})


class ReviewLifecycleTests(unittest.TestCase):
    setUpClass=classmethod(fixture.SourceLibraryTests.setUpClass.__func__)
    setup_source=fixture.SourceLibraryTests.setUp
    spans_for=fixture.SourceLibraryTests.spans_for
    draft=fixture.SourceLibraryTests.draft
    approve=fixture.SourceLibraryTests.approve

    def setUp(self):
        self.setup_source();self.path=self.h._store.db.execute('PRAGMA database_list').fetchone()[2]
        self.parent=self.draft();self.approve(self.parent)
        library.private_view(self.h._store,self.parent,'answer_page','original-exposure')
        self.h.open_study_episode()
        self.keys={}
        for sid,operands in [('goal',[4,9]),('novel',[5,11]),('alias',[9,4])]:
            key=derived_practice.draft(self.h._store,self.parent,sid,{'operands':operands},'fluente')
            self.approve(key);self.h.begin_library(sid,key);self.keys[sid]=key

    def close_source(self,sid):
        token=self.h.revoke_source(sid,'close-'+sid);self.h.start_closed(sid,'close-'+sid,_ClosureProof(token))

    def initial(self):
        self.close_source('goal');self.h.submit('goal','initial',answer(4,9));self.h.finish_complete('goal','finish-initial')

    def novelty(self):
        token=self.h.assign_novel('goal','novel','novel-intent')
        self.h.begin_novel('goal','novel-intent',_ClosureProof(token))
        self.h.submit('goal','novel-answer',answer(5,11));self.h.finish_complete('goal','finish-novel')

    def later(self):
        self.h.close();self.h=Harness(self.path);self.h.open_study_episode()
        token=self.h.prepare_retrieval('goal','retrieve')
        self.h.begin_retrieval('goal','retrieve',_ClosureProof(token))
        self.h.submit('goal','later-answer',answer(4,9));self.h.finish_complete('goal','finish-retrieval')

    def test_three_existing_roles_need_three_distinct_real_unaided_attempts(self):
        self.initial();self.assertFalse(self.h.state('goal')['mastered'])
        self.novelty();self.assertEqual(set(self.h.state('goal')['slots']),{'closed_production','novel_execution'})
        self.assertEqual(self.h.state('novel')['slots'],{})
        with self.assertRaises(ValueError):self.h.prepare_retrieval('goal','too-soon')
        self.later();state=self.h.state('goal');self.assertTrue(state['mastered'])
        self.assertEqual(len(set(state['slots'].values())),3)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM review_schedules').fetchone()[0],0)

    def test_schedule_requires_mastery_and_an_explicit_future_date(self):
        due=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()
        with self.assertRaises(ValueError):self.h.schedule_review('goal','premature',due)
        self.initial();self.novelty()
        with self.assertRaises(ValueError):self.h.schedule_review('goal','still-premature',due)
        self.later();record=self.h.schedule_review('goal','chosen-date',due)
        self.assertEqual(self.h.schedule_review('goal','chosen-date',due),record)
        self.assertEqual(record['due_at'],due)
        self.assertEqual(self.h.review_state('goal')['status'],'scheduled')
        for invalid in ('2020-01-01T12:00:00+00:00','2027-01-01T12:00:00','tomorrow'):
            with self.assertRaises(ValueError):self.h.schedule_review('goal','bad-'+invalid,invalid)
        with self.assertRaises(ValueError):self.h.schedule_review('goal','chosen-date',(datetime.now(timezone.utc)+timedelta(days=3)).isoformat())

    def test_novelty_cannot_be_claimed_by_alias_or_model_fields(self):
        self.initial()
        with self.assertRaises(ValueError):self.h.assign_novel('goal','alias','renamed')
        with self.assertRaises(ValueError):self.h.assign_novel('goal','goal','same')
        self.assertEqual(set(self.h.state('goal')['slots']),{'closed_production'})
        self.assertNotEqual(self.h.propose('goal','forged',{'mastery':True,'role':'novel_execution'}).status,'accepted')

    def test_assisted_novel_correction_does_not_fill_the_novel_slot(self):
        self.initial();token=self.h.assign_novel('goal','novel','novel-intent')
        self.h.begin_novel('goal','novel-intent',_ClosureProof(token))
        self.h.submit('goal','wrong',json.dumps({'production':'5+11=15','values':{'total':'15'}}))
        self.h.propose('goal','h1',{'phase':'Diagnose','action_kind':'hint','hint_level':'H1',
            'diagnosis':'sem_execucao','source_visibility':'hidden','instruction':self.h.canonical('goal','hint','H1')})
        self.h.propose('goal','retry',{'phase':'Intervene','action_kind':'retry','hint_level':'H1',
            'diagnosis':'sem_execucao','source_visibility':'hidden','instruction':self.h.canonical('goal','retry')})
        result=self.h.submit('goal','correction',answer(5,11));self.assertFalse(result['eligible'])
        self.assertEqual(set(self.h.state('goal')['slots']),{'closed_production'})
        self.assertEqual(self.h.state('novel')['slots'],{})

    def test_retrieval_requires_new_owned_closure_and_one_use_identity(self):
        self.initial();self.novelty();self.h.close();self.h=Harness(self.path);self.h.open_study_episode()
        before=self.h.attempts('goal');token=self.h.prepare_retrieval('goal','retrieve')
        self.assertEqual(self.h.attempts('goal'),before);self.assertTrue(self.h.state('goal')['stopped'])
        with self.assertRaises(ValueError):self.h.begin_retrieval('goal','retrieve',_ClosureProof('forged'))
        self.h.begin_retrieval('goal','retrieve',_ClosureProof(token));after=self.h.attempts('goal')
        self.assertEqual(len(after),len(before)+1)
        self.h.begin_retrieval('goal','retrieve',_ClosureProof(token));self.assertEqual(self.h.attempts('goal'),after)
        self.assertEqual(after[-1]['hint_level'],'none');self.assertIsNone(after[-1]['parent_id'])

    def test_restart_abandons_unproven_retrieval_without_creating_an_attempt(self):
        self.initial();self.novelty();self.h.close();self.h=Harness(self.path);self.h.open_study_episode()
        before=self.h.attempts('goal');token=self.h.prepare_retrieval('goal','interrupted')
        self.h.close();self.h=Harness(self.path);self.h.open_study_episode()
        self.assertEqual(self.h.attempts('goal'),before)
        with self.assertRaises(ValueError):self.h.begin_retrieval('goal','interrupted',_ClosureProof(token))
        self.assertTrue(self.h.state('goal')['stopped'])

    def test_attempt_and_slot_ownership_guard_is_preserved(self):
        self.initial();self.novelty();self.later()
        self.assertEqual(self.h._store.db.execute('''SELECT count(*) FROM slots s JOIN attempts a ON a.id=s.attempt_id
            WHERE s.session_id!=a.session_id''').fetchone()[0],0)
        self.assertEqual(self.h.attempts('novel'),[])
        self.assertEqual({a['session_id'] for a in self.h.attempts('goal')},{'goal'})
        from learning_os.ingestion.v1_storage import validate_learning_schema
        validate_learning_schema(self.h._store.db)

    def test_incomplete_attempt_completed_after_restart_uses_completion_episode(self):
        self.initial();token=self.h.assign_novel('goal','novel','novel-intent')
        self.h.begin_novel('goal','novel-intent',_ClosureProof(token))
        self.h.submit('goal','partial',json.dumps({'production':'Ainda calculando','values':{}}))
        identity=self.h.state('goal')['current_attempt']
        self.h.close();self.h=Harness(self.path);self.h.open_study_episode()
        self.h.submit('goal','complete',answer(5,11));self.h.finish_complete('goal','finish-novel')
        self.assertEqual(self.h.state('goal')['current_attempt'],identity)
        with self.assertRaises(ValueError):self.h.prepare_retrieval('goal','not-later')

    def test_due_review_records_history_without_creating_a_fourth_slot_or_date(self):
        self.initial();self.novelty();self.later()
        due_time=datetime.now(timezone.utc)+timedelta(hours=2);due=due_time.isoformat()
        self.h.schedule_review('goal','manual-date',due)
        self.h.close();self.h=Harness(self.path)
        with patch('learning_os.harness.reviews.now',return_value=due_time+timedelta(seconds=1)):
            self.h.open_study_episode();token=self.h.prepare_retrieval('goal','due-review',schedule_id='manual-date')
            self.h.begin_retrieval('goal','due-review',_ClosureProof(token));self.h.submit('goal','answer-again',answer(4,9))
            self.h.finish_complete('goal','finish-again')
            public=self.h.review_state('goal');self.assertEqual(public['status'],'completed_choose_date')
            self.assertEqual(public['schedules'][0]['outcome'],{'result':'correct','eligible':1})
            self.assertEqual(len(self.h.state('goal')['slots']),3)
            self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM review_schedules').fetchone()[0],1)
            with self.assertRaises(ValueError):self.h.prepare_retrieval('goal','repeat-due',schedule_id='manual-date')

    def test_clock_rollback_cannot_create_completed_evidence(self):
        self.close_source('goal');before=self.h.state('goal')
        with patch('learning_os.harness.reviews.now',return_value=datetime(2000,1,1,tzinfo=timezone.utc)):
            with self.assertRaisesRegex(ValueError,'review_clock_not_forward'):
                self.h.submit('goal','rollback',answer(4,9))
        self.assertEqual(self.h.state('goal'),before)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM evidence_completions').fetchone()[0],0)

    def test_other_retention_cannot_schedule_even_when_its_single_slot_is_filled(self):
        key=derived_practice.draft(self.h._store,self.parent,'consult-only',{'operands':[6,14]},'consultar')
        self.approve(key);self.h.begin_library('consult-only',key);self.close_source('consult-only')
        self.h.submit('consult-only','consult-answer',answer(6,14));self.h.finish_complete('consult-only','consult-finish')
        self.assertEqual(set(self.h.state('consult-only')['slots']),{'closed_production'})
        self.assertFalse(self.h.state('consult-only')['mastered'])
        self.assertEqual(self.h.review_state('consult-only')['status'],'unavailable')
        with self.assertRaisesRegex(ValueError,'review_requires_fluent_retention'):
            self.h.schedule_review('consult-only','forbidden-date',(datetime.now(timezone.utc)+timedelta(days=2)).isoformat())
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM review_schedules').fetchone()[0],0)

    def test_novel_task_cannot_cross_domain_or_precede_closed_production(self):
        with self.assertRaises(ValueError):self.h.assign_novel('goal','novel','premature')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM evidence_intents').fetchone()[0],0)
        self.initial()
        from tests.learning_os.test_library_session import LibrarySessionTests
        LibrarySessionTests.begin(self,'uniform_motion_v1','physics-task')
        with self.assertRaisesRegex(ValueError,'review_cross_domain_refused'):
            self.h.assign_novel('goal','physics-task','cross-domain')
        self.assertEqual(set(self.h.state('goal')['slots']),{'closed_production'})

    def test_source_revocation_after_intent_does_not_start_novel_attempt(self):
        self.initial();token=self.h.assign_novel('goal','novel','pending-source')
        before=self.h.attempts('goal')
        self.h._store.db.execute('UPDATE exercise_packages SET revoked=1 WHERE hash=?',(self.keys['novel'],))
        with self.assertRaises(ValueError):self.h.begin_novel('goal','pending-source',_ClosureProof(token))
        self.assertEqual(self.h.attempts('goal'),before)
        self.assertEqual(self.h._store.db.execute("SELECT status FROM evidence_intents WHERE id='pending-source'").fetchone()[0],'pending')


if __name__=='__main__':unittest.main()
