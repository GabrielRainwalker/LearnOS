"""Shared surface projection over reviewed extended packages, no fake agent loop."""
import json
import time
import unittest
from pathlib import Path

from learning_os.surface.catalog_session import CatalogSession,CatalogDevelopmentPermit
from learning_os.harness.session_lifecycle import _ClosureProof
from tests.learning_os import test_library_session as library


class LibrarySurfaceTests(unittest.TestCase):
    state_prefix='learning-os-m6c-library-'
    setUpClass=classmethod(library.LibrarySessionTests.setUpClass.__func__)
    spans_for=library.LibrarySessionTests.spans_for
    draft=library.LibrarySessionTests.draft
    approve=library.LibrarySessionTests.approve
    begin=library.LibrarySessionTests.begin

    def setUp(self):
        library.LibrarySessionTests.setUp(self)
        self.root=Path(self.temp.name);self.s=None
        self.addCleanup(lambda:self.s.close() if self.s else None)

    def surface(self):
        self.s=CatalogSession(self.root/'learning-os.sqlite3',self.root/'surface.sqlite3',None,
            CatalogDevelopmentPermit({},self.root,workspace=True))
        self.events=[];self.s.on_source_close=lambda *args:self.events.append(args)

    def select(self,sid,entry='practice'):
        row=self.h._store.db.execute('SELECT catalog_id FROM catalog_bindings WHERE session_id=?',(sid,)).fetchone()
        identity=self.s.catalog()['request_id']
        self.s.navigate(identity,'select',json.dumps({'exercise':row[0],'entry':entry}))
        self.s.browser_closed(identity,'navigate',_ClosureProof(self.events[-1][2]));self.s.prepare_view()

    def start(self):
        identity=self.s.progress()['request_id'];self.s.operate(identity,'start')
        self.s.browser_closed(identity,'start',_ClosureProof(self.events[-1][2]))

    def test_forms_are_domain_specific_and_public_without_private_verifier_fields(self):
        ids=[self.begin(domain,logical=domain.replace('_','-'))[0] for domain in ('integer_addition_v2','uniform_motion_v1','python_trace_v1')]
        self.surface()
        measurements=[]
        for sid,field in zip(ids,('total','distance_m','trace')):
            self.select(sid)
            began=time.perf_counter();public=self.s.progress();measurements.append(time.perf_counter()-began)
            self.assertEqual([f['name'] for f in public['form']],[field])
            self.assertFalse(public['source_available'])
            for private in ('SOLUTION','READING','domain_spec','private_solution','source_path','tolerance'):
                self.assertNotIn(private,json.dumps(public))
        self.evidence={'public_progress_seconds':measurements}

    def test_trace_success_and_summary_never_claim_execution_or_conceptual_mastery(self):
        sid,_=self.begin('python_trace_v1');self.surface();self.select(sid);self.start()
        public=self.s.progress()
        self.assertIn('for increment in [3, 4]:',public['parameters']['reference_code'])
        receipt=self.s.operate(public['request_id'],'attempt',json.dumps({'production':'Minha previsão','values':{'trace':'5,9'}}))
        self.assertEqual(receipt,{'status':'correct'})
        self.s.operate(self.s.progress()['request_id'],'finish')
        public=self.s.progress()
        self.assertTrue(public['stopped']);self.assertEqual(public['summary']['result'],'independent_trace_success')
        entry=next(a for a in public['workspace']['activities'] if a['logical_id']=='synthetic-example')
        self.assertEqual(entry['progress']['independent_numeric_successes'],0)
        self.assertEqual(entry['progress']['independent_trace_predictions'],1)
        self.assertFalse(entry['progress']['conceptual_understanding_verified'])

    def test_start_without_owned_closure_proof_cannot_commit_attempt(self):
        sid,_=self.begin();self.surface();self.select(sid)
        identity=self.s.progress()['request_id'];self.s.operate(identity,'start')
        with self.assertRaises(ValueError):self.s.browser_closed(identity,'start',None)
        self.assertEqual(self.h.attempts(sid),[])

    def test_eight_bound_exercises_keep_the_selected_frame_and_private_content_isolated(self):
        ids=[self.begin(logical='synthetic-problem-'+str(i))[0] for i in range(8)]
        self.surface();self.select(ids[-1])
        before=time.perf_counter();public=self.s.progress();seconds=time.perf_counter()-before
        self.assertEqual(public['parameters']['operands'],[3,8])
        self.assertEqual(len(public['workspace']['activities']),9)
        self.assertNotIn('SOLUTION',json.dumps(public));self.assertNotIn('domain_spec',json.dumps(public))
        self.assertEqual(self.s.session_id,ids[-1]);self.assertEqual(self.h.attempts(ids[-1]),[])
        self.evidence={'eight_exercise_progress_seconds':seconds}


if __name__=='__main__':unittest.main()
