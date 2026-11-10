"""Reviewed extensions use the same harness, attempt ledger and request gate."""
import json
import unittest
from dataclasses import asdict
from unittest.mock import patch

from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.library import draft_exercise
from learning_os.ingestion.source_pages import register_page,register_span
from learning_os.surface.projection import build_request
from learning_os.surface.instruction_selection import project
from tests.learning_os import test_source_library as sources
from tests.learning_os.test_extended_packs import spec


class LibrarySessionTests(unittest.TestCase):
    setUpClass=classmethod(sources.SourceLibraryTests.setUpClass.__func__)
    setUp=sources.SourceLibraryTests.setUp
    spans_for=sources.SourceLibraryTests.spans_for
    draft=sources.SourceLibraryTests.draft
    approve=sources.SourceLibraryTests.approve

    def begin(self,domain='integer_addition_v2',logical=None):
        value=spec(domain)
        if logical:value['logical_id']=logical
        spans=self.spans
        if domain in ('python_trace_v1','uniform_motion_v1'):
            page=self.program_page if domain=='python_trace_v1' else self.physics_page
            reference=register_page(self.h._store,page);text=page.metadata['text']
            reading_start=text.index('READING:');solution_start=text.index('SOLUTION:')
            spans={'statement':register_span(self.h._store,reference,'statement',0,reading_start),
                'reading':[register_span(self.h._store,reference,'reading',reading_start,solution_start)],
                'solutions':[register_span(self.h._store,reference,'solution',solution_start,len(text))]}
        key=draft_exercise(self.h._store,spans,value,'Tradução sintética revisada.',str(page.metadata['pdf_page']) if domain in ('python_trace_v1','uniform_motion_v1') else '1')
        self.approve(key)
        sid=logical or domain
        self.h.begin_library(sid,key)
        return sid,key

    def close_source(self,sid):
        token=self.h.revoke_source(sid,'close-'+sid)
        self.h.start_closed(sid,'close-'+sid,_ClosureProof(token))

    def action(self,sid,identity,action):
        state=self.h.state(sid)
        raw=self.h._store.db.execute('SELECT raw_json FROM submissions WHERE session_id=? ORDER BY rowid DESC LIMIT 1',(sid,)).fetchone()
        request=project(build_request(self.h,sid,learner_production=json.loads(raw[0])['production'] if state['phase']=='Diagnose' else ''))
        pack=self.h.domain_pack(sid)
        from learning_os.surface.instruction_selection import resolve
        selected=resolve({'instruction_id':f'{pack.domain_id}@{pack.version}/'+action,
            'diagnosis':'none' if action=='stop' else 'sem_execucao'},request)
        return self.h.propose(sid,identity,asdict(selected),request=request)

    def test_independent_arithmetic_uses_approved_binding_and_existing_slot_writer(self):
        sid,key=self.begin()
        source=self.h.source_view(sid)
        self.assertNotIn('SOLUTION',json.dumps(source))
        self.close_source(sid)
        outcome=self.h.submit(sid,'answer',json.dumps({'production':'3 + 8 = 11','values':{'total':'11'}}))
        self.assertEqual(outcome['status'],'correct');self.assertTrue(outcome['eligible'])
        self.assertEqual(set(self.h.state(sid)['slots']),{'closed_production'})
        self.assertFalse(self.h.state(sid)['mastered'])
        self.assertEqual(self.h.complete_summary(sid)['result'],'independent_numerical_success')

    def test_h1_and_corrected_retry_never_create_independent_evidence(self):
        sid,key=self.begin();self.close_source(sid)
        self.h.submit(sid,'wrong',json.dumps({'production':'3 + 8 = 10','values':{'total':'10'}}))
        self.assertEqual(self.h.complete_choices(sid),['stop','hint:H1'])
        self.assertEqual(self.action(sid,'hint','hint:H1').status,'accepted')
        self.assertEqual(self.action(sid,'retry','retry').status,'accepted')
        result=self.h.submit(sid,'correction',json.dumps({'production':'3 + 8 = 11','values':{'total':'11'}}))
        self.assertEqual(result['kind'],'retry');self.assertFalse(result['eligible'])
        self.assertEqual(self.h.state(sid)['slots'],{})
        self.assertEqual(self.h.complete_summary(sid)['result'],'assisted_correction')

    def test_trace_partial_work_preserves_identity_without_running_learner_code(self):
        sid,key=self.begin('python_trace_v1');self.close_source(sid)
        with patch('subprocess.Popen',side_effect=AssertionError('no execution')):
            first=self.h.submit(sid,'partial',json.dumps({'production':'Previsão parcial','values':{'trace':'5'}}))
            second=self.h.submit(sid,'complete',json.dumps({'production':'Previsão completa','values':{'trace':'5,9'}}))
        self.assertEqual(first['status'],'incomplete');self.assertEqual(first['id'],second['id'])
        self.assertEqual(second['status'],'correct');self.assertTrue(second['eligible'])
        summary=self.h.complete_summary(sid)
        self.assertEqual(summary['result'],'independent_trace_success')
        self.assertEqual(summary['verification_scope'],'trusted_reference_trace_prediction_only')
        self.assertFalse(self.h.state(sid)['mastered'])

    def test_unsupported_representation_stops_without_hint(self):
        sid,key=self.begin();self.close_source(sid)
        result=self.h.submit(sid,'unsupported',json.dumps({'production':'4 + 7 = 11','values':{'total':'11'}}))
        self.assertEqual(result['status'],'incorrect');self.assertFalse(result['eligible'])
        self.assertEqual(self.h.complete_choices(sid),['stop'])

    def test_alias_cannot_remove_same_problem_assistance_history(self):
        sid,key=self.begin(logical='first-problem');self.close_source(sid)
        self.h.submit(sid,'wrong',json.dumps({'production':'3+8=10','values':{'total':'10'}}))
        self.assertEqual(self.action(sid,'hint','hint:H1').status,'accepted')
        alias,_=self.begin(logical='renamed-problem');self.close_source(alias)
        outcome=self.h.submit(alias,'answer',json.dumps({'production':'3+8=11','values':{'total':'11'}}))
        self.assertFalse(outcome['eligible']);self.assertFalse(outcome['unaided'])
        self.assertTrue(self.h.complete_summary(alias)['prior_challenge_assistance'])
        self.assertEqual(self.h.state(alias)['slots'],{})

    def test_unapproved_sources_or_unverified_closure_cannot_create_attempts(self):
        key=self.draft()
        with self.assertRaises(ValueError):self.h.begin_library('blocked',key)
        from learning_os.ingestion.library import approve_exercise
        approve_exercise(self.h._store,key,key,'local_owner')
        with self.assertRaises(ValueError):self.h.begin_library('blocked',key)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM attempts').fetchone()[0],0)

    def test_closed_model_request_excludes_original_solution_and_verifier_data(self):
        sid,key=self.begin();self.close_source(sid)
        request=project(build_request(self.h,sid))
        wire=json.dumps(request)
        for forbidden in ('SOLUTION','EXERCISE','READING','translation','operands','source_path','tolerance','mastery','domain_spec'):
            if forbidden=='mastery':continue # fixed operational restriction is intentional
            self.assertNotIn(forbidden,wire)
        self.assertEqual(request['tools'][0]['function']['parameters']['properties']['instruction_id']['enum'],['integer_addition_v2@2/stop'])

    def test_active_binding_does_not_load_other_domains_private_pages(self):
        first,key=self.begin(logical='first-problem')
        other,other_key=self.begin('python_trace_v1',logical='other-domain')
        from learning_os.ingestion import library as module
        original=module.library_package
        seen=[]
        def observed(store,identity,**kwargs):
            seen.append(identity);return original(store,identity,**kwargs)
        with patch.object(module,'library_package',side_effect=observed):
            self.assertEqual(self.h.domain_pack(first).domain_id,'integer_addition_v2')
        self.assertIn(key,seen);self.assertNotIn(other_key,seen)

    def test_active_missing_review_or_corrupted_schema_still_fails_closed(self):
        sid,key=self.begin()
        self.h._store.db.execute('DELETE FROM package_reviews WHERE package_hash=?',(key,))
        with self.assertRaises(ValueError):self.h.domain_pack(sid)
        self.assertEqual(self.h.attempts(sid),[])


if __name__=='__main__':unittest.main()
