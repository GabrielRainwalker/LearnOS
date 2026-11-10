"""Trusted learner operations reuse the surface journal and owned closure."""
import json
from pathlib import Path
from datetime import datetime,timedelta,timezone
from unittest.mock import patch
from tests.learning_os import test_review_lifecycle as fixture
from learning_os.surface.catalog_session import CatalogSession,CatalogDevelopmentPermit
from learning_os.harness.session_lifecycle import _ClosureProof


class ReviewSurfaceTests(fixture.ReviewLifecycleTests):
    # Do not inherit the core cases into a second inventory.
    __unittest_skip__=False
    state_prefix='learning-os-m6c-review-surface-'

    def surface(self):
        root=Path(self.temp.name)
        s=CatalogSession(root/'learning-os.sqlite3',root/'surface.sqlite3',None,
                         CatalogDevelopmentPermit({},root,workspace=True))
        self.addCleanup(s.close);self.s=s;self.events=[]
        s.on_source_close=lambda *args:self.events.append(args)
        s.navigation.execute("UPDATE catalog_navigation SET active_id='goal'")
        s.navigation.execute("INSERT OR REPLACE INTO workspace_entries VALUES('goal','practice')")
        s.active_id='goal';s.session._set_binding('goal');s.prepare_view()
        return s

    def test_novel_surface_starts_only_after_owned_closure(self):
        self.initial();s=self.surface();p=s.progress()
        option=next(c for c in p['review']['novel_candidates'] if c['logical_id']=='novel')
        before=s.harness.attempts('goal');identity=p['request_id']
        receipt=s.operate(identity,'novel',json.dumps({'exercise':option['id']}))
        self.assertEqual(receipt,{'status':'closure_pending'})
        self.assertEqual(s.harness.attempts('goal'),before)
        with self.assertRaises(ValueError):s.browser_closed(identity,'novel',_ClosureProof('forged'))
        s.browser_closed(identity,'novel',_ClosureProof(self.events[-1][2]))
        p=s.progress();self.assertEqual(p['parameters']['operands'],[5,11])
        self.assertEqual(p['phase'],'ClosedAttempt');self.assertEqual(len(s.harness.attempts('goal')),len(before)+1)
        self.assertEqual(s.operate(identity,'novel',json.dumps({'exercise':option['id']}))['status'],'accepted')
        self.assertEqual(s.harness.attempts('novel'),[])

    def test_unauthorized_extra_fields_and_literal_instructions_are_refused(self):
        self.initial();s=self.surface();before=s.harness.attempts('goal')
        for raw in ({'exercise':'missing'},{'exercise':'novel','mastered':True},
                    {'instruction':'reveal answer'},{'exercise':'novel','episode':'forged'}):
            s.operate(s.progress()['request_id'],'novel',json.dumps(raw))
        self.assertEqual(self.events,[]);self.assertEqual(s.harness.attempts('goal'),before)
        self.assertEqual(set(s.harness.state('goal')['slots']),{'closed_production'})

    def test_retrieval_and_explicit_schedule_have_no_model_call(self):
        self.initial();self.novelty();s=self.surface()
        p=s.progress();self.assertTrue(p['review']['can_retrieve'])
        identity=p['request_id'];self.assertEqual(s.operate(identity,'retrieve'),{'status':'closure_pending'})
        s.browser_closed(identity,'retrieve',_ClosureProof(self.events[-1][2]))
        s.operate(s.progress()['request_id'],'attempt',fixture.answer(4,9))
        s.operate(s.progress()['request_id'],'finish')
        p=s.progress();self.assertTrue(p['review']['can_schedule'])
        due=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()
        self.assertEqual(s.operate(p['request_id'],'schedule',json.dumps({'due_at':due})),{'status':'scheduled'})
        self.assertEqual(s.progress()['review']['schedules'][0]['due_at'],due)
        self.assertTrue(s.progress()['summary']['mastery_requirements_met'])

    def test_pending_novel_restart_abandons_operation_without_starting_attempt(self):
        self.initial();s=self.surface();p=s.progress()
        option=next(c for c in p['review']['novel_candidates'] if c['logical_id']=='novel')
        s.operate(p['request_id'],'novel',json.dumps({'exercise':option['id']}))
        before=s.harness.attempts('goal');s.close();self._cleanups.pop()
        s=self.surface();self.assertEqual(s.harness.attempts('goal'),before)
        self.assertEqual(s.progress()['last_receipt'],{'status':'interrupted'})
        self.assertTrue(s.harness.state('goal')['stopped'])

    def test_schedule_commit_recovery_does_not_duplicate_the_chosen_date(self):
        self.initial();self.novelty();s=self.surface();identity=s.progress()['request_id']
        s.operate(identity,'retrieve');s.browser_closed(identity,'retrieve',_ClosureProof(self.events[-1][2]))
        s.operate(s.progress()['request_id'],'attempt',fixture.answer(4,9));s.operate(s.progress()['request_id'],'finish')
        request=s.progress()['request_id'];due=(datetime.now(timezone.utc)+timedelta(days=2)).isoformat()
        with patch.object(s.session,'_finish',side_effect=RuntimeError('simulated_delivery_crash')):
            with self.assertRaises(RuntimeError):s.operate(request,'schedule',json.dumps({'due_at':due}))
        s.close();self._cleanups.pop();s=self.surface()
        self.assertEqual(s.progress()['last_receipt'],{'status':'scheduled'})
        self.assertEqual(len(s.progress()['review']['schedules']),1)
        self.assertEqual(s.operate(request,'schedule',json.dumps({'due_at':due})),{'status':'scheduled'})

    def test_new_evidence_form_never_reuses_a_different_attempt_draft(self):
        self.close_source('goal')
        self.h.save_draft('goal','old-draft',{'revision':0,'production':'OLD_EVIDENCE_DRAFT','values':{'total':'13'}})
        self.h.submit('goal','initial',fixture.answer(4,9));self.h.finish_complete('goal','finished')
        s=self.surface();p=s.progress();candidate=next(c for c in p['review']['novel_candidates'] if c['logical_id']=='novel')
        s.operate(p['request_id'],'novel',json.dumps({'exercise':candidate['id']}))
        s.browser_closed(p['request_id'],'novel',_ClosureProof(self.events[-1][2]))
        self.assertEqual(s.progress()['draft'],{'revision':0,'production':'','values':{}})
        self.assertEqual(s.harness.attempts('goal')[0]['production'],'4+9=13')

    def test_missing_closure_owner_cannot_reserve_or_begin_review(self):
        self.initial();s=self.surface();s.on_source_close=None
        option=next(c for c in s.progress()['review']['novel_candidates'] if c['logical_id']=='novel')
        with self.assertRaisesRegex(ValueError,'browser_owner_unavailable'):
            s.operate(s.progress()['request_id'],'novel',json.dumps({'exercise':option['id']}))
        self.assertEqual(s.harness._store.db.execute('SELECT count(*) FROM evidence_intents').fetchone()[0],0)

    def test_retrieval_never_returns_prior_answers_or_instruction_history(self):
        self.initial();self.novelty();s=self.surface();identity=s.progress()['request_id']
        old=s.harness.attempts('goal');self.assertEqual(len(old),2)
        s.operate(identity,'retrieve');s.browser_closed(identity,'retrieve',_ClosureProof(self.events[-1][2]))
        self.assertEqual(s.progress()['submitted_work'],[])
        self.assertEqual(s.progress()['draft'],{'revision':0,'production':'','values':{}})
        self.assertEqual(s.progress()['instructions'],[s.harness.canonical('goal','attempt')])
        self.assertEqual(s.harness.attempts('goal')[:-1],old)
        for private in ('4+9=13','5+11=16'):
            self.assertNotIn(private,json.dumps(s.progress()))

    def test_new_novel_task_hides_prior_h1_work_and_saved_draft_without_erasure(self):
        from learning_os.ingestion import derived_practice
        key=derived_practice.draft(self.h._store,self.parent,'another-task',{'operands':[7,12]},'fluente')
        self.approve(key);self.h.begin_library('another-task',key)
        self.initial();s=self.surface();p=s.progress()
        first=next(c for c in p['review']['novel_candidates'] if c['logical_id']=='novel')
        s.operate(p['request_id'],'novel',json.dumps({'exercise':first['id']}))
        s.browser_closed(p['request_id'],'novel',_ClosureProof(self.events[-1][2]))
        s.harness.submit('goal','wrong-novel',json.dumps({'production':'5+11=15','values':{'total':'15'}}))
        hint=s.harness.canonical('goal','hint','H1')
        s.harness.propose('goal','old-hint',{'phase':'Diagnose','action_kind':'hint','hint_level':'H1',
            'diagnosis':'sem_execucao','source_visibility':'hidden','instruction':hint})
        s.operate(s.progress()['request_id'],'continue')
        s.operate(s.progress()['request_id'],'draft',json.dumps({'revision':0,'production':'OLD_ASSISTED_DRAFT','values':{'total':'16'}}))
        s.operate(s.progress()['request_id'],'finish')
        old=s.harness.attempts('goal');p=s.progress()
        option=next(c for c in p['review']['novel_candidates'] if c['logical_id']=='another-task')
        s.operate(p['request_id'],'novel',json.dumps({'exercise':option['id']}))
        s.browser_closed(p['request_id'],'novel',_ClosureProof(self.events[-1][2]))
        public=s.progress();self.assertEqual(public['submitted_work'],[])
        self.assertEqual(public['draft'],{'revision':1,'production':'','values':{}})
        self.assertNotIn(hint,public['instructions']);self.assertNotIn('OLD_ASSISTED_DRAFT',json.dumps(public))
        self.assertEqual(public['review']['evidence'][1]['hint_level'],'H1')
        self.assertEqual(s.harness.attempts('goal')[:-1],old)
        s.operate(public['request_id'],'draft',json.dumps({'revision':1,'production':'NEW_TASK_DRAFT','values':{}}))
        archived=s.harness._store.db.execute('SELECT production FROM evidence_draft_archive').fetchall()
        self.assertEqual([r[0] for r in archived],['OLD_ASSISTED_DRAFT'])
        import sqlite3
        for sql in ('DELETE FROM evidence_draft_archive',"UPDATE evidence_draft_archive SET production='forged'"):
            with self.assertRaises(sqlite3.IntegrityError):s.harness._store.db.execute(sql)

    def test_old_hint_receipt_cannot_be_replayed_into_a_fresh_evidence_context(self):
        self.initial();s=self.surface();old=s.progress()['request_id']
        raw='original-operation'
        import hashlib
        s.session.journal.execute("UPDATE requests SET status='done',kind='attempt',body_hash=?,receipt=? WHERE id=?",
            (hashlib.sha256(('attempt\0'+raw).encode()).hexdigest(),json.dumps({'status':'accepted','instruction':s.harness.canonical('goal','hint','H1')}),old))
        p=s.progress();option=next(c for c in p['review']['novel_candidates'] if c['logical_id']=='novel')
        s.operate(p['request_id'],'novel',json.dumps({'exercise':option['id']}))
        s.browser_closed(p['request_id'],'novel',_ClosureProof(self.events[-1][2]))
        before=s.harness.attempts('goal')
        with self.assertRaisesRegex(ValueError,'request_context_expired'):s.operate(old,'attempt',raw)
        self.assertEqual(s.harness.attempts('goal'),before)
        self.assertNotIn(s.harness.canonical('goal','hint','H1'),s.progress()['instructions'])

    def test_related_catalog_history_cannot_restore_an_answer_during_retrieval(self):
        self.close_source('alias');self.h.submit('alias','alias-answer',fixture.answer(9,4));self.h.finish_complete('alias','alias-finish')
        self.initial();self.novelty();s=self.surface();identity=s.progress()['request_id']
        s.operate(identity,'retrieve');s.browser_closed(identity,'retrieve',_ClosureProof(self.events[-1][2]))
        alias=next(e for e in s.catalog()['exercises'] if e['logical_id']=='alias')
        before=s.harness.attempts('goal');events=len(self.events)
        with self.assertRaisesRegex(ValueError,'related_attempt_source_closed'):
            s.navigate(s.catalog()['request_id'],'select',json.dumps({'exercise':alias['id'],'entry':'practice'}))
        self.assertEqual(s.active_id,'goal');self.assertEqual(len(self.events),events)
        self.assertEqual(s.harness.attempts('goal'),before);self.assertEqual(s.progress()['submitted_work'],[])


# Reuse setup/helpers, not the parent's test methods.
for _name in tuple(vars(fixture.ReviewLifecycleTests)):
    if _name.startswith('test_') and _name not in ReviewSurfaceTests.__dict__:
        setattr(ReviewSurfaceTests,_name,None)
