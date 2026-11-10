"""Immutable, reviewed source comparisons never alter exercises or mastery."""
import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from reportlab.pdfgen import canvas
from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.storage import upgrade,upgrade_catalog
from learning_os.ingestion.v1_storage import upgrade_learning
from learning_os.ingestion.source_pages import extract_selected_page,register_page,register_span,SourceError
from learning_os.ingestion.library import draft_exercise,approve_exercise
from learning_os.ingestion.catalog import close_review
from learning_os.ingestion import grounding
from tests.learning_os.test_source_pages import POPPLER
from tests.learning_os.test_extended_packs import spec


class ReviewedGroundingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sources=tempfile.TemporaryDirectory(prefix='learning-os-grounding-originals-');cls.addClassCleanup(cls.sources.cleanup)
        cls.pages=[]
        for index,equation in enumerate(('d = v * t','2*d = 2*v*t')):
            output=io.BytesIO();c=canvas.Canvas(output)
            for y,text in ((740,'EXERCISE: Constant speed 3 m/s for 4 s. Find distance.'),
                           (710,'READING: '+equation),(680,'PRIVATE SOLUTION: 12 m.')):c.drawString(20,y,text)
            c.save();path=Path(cls.sources.name)/('synthetic-motion-'+str(index)+'.pdf');path.write_bytes(output.getvalue())
            cls.pages.append(extract_selected_page(path,POPPLER,hashlib.sha256(path.read_bytes()).hexdigest(),1))

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix=getattr(self,'state_prefix','learning-os-grounding-state-'));self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.h=Harness(self.root/'learning-os.sqlite3');self.addCleanup(lambda:self.h.close())
        self.h.begin_complete('p');upgrade(self.h._store);upgrade_catalog(self.h._store);upgrade_learning(self.h._store)
        self.keys=[];self.spans=[]
        for index,page in enumerate(self.pages):
            ref=register_page(self.h._store,page);text=page.metadata['text']
            def span(kind,label):
                start=text.index(label);end=text.find('\n',start)
                return register_span(self.h._store,ref,kind,start,len(text) if end==-1 else end)
            spans={'statement':span('statement','EXERCISE:'),'reading':[span('reading','READING:')],
                   'solutions':[span('solution','PRIVATE SOLUTION:')]}
            package=spec('uniform_motion_v1');package['logical_id']='motion-'+str(index)
            key=draft_exercise(self.h._store,spans,package,'Determine a distância em metros.','1')
            approve_exercise(self.h._store,key,key,'local_owner');close_review(self.h._store,key,_ClosureProof('review-to-reading'))
            self.h.begin_library('motion-'+str(index),key);self.keys.append(key);self.spans.append(spans)

    def proposal(self):
        return {'root_package':self.keys[0],'normalized_text':'d = v * t','requires_visual':False,
            'links':[{'package_hash':key,'span_id':self.spans[i]['reading'][0],
                      'anchor':('d = v * t','2*d = 2*v*t')[i],'relation':'supports','modality':'equation'}
                     for i,key in enumerate(self.keys)],
            'lineage':[{'sources':sorted(p.metadata['source_sha256'] for p in self.pages),
                        'lineage':'independent','reason':'Synthetic independent originals explicitly reviewed.'}]}

    def approve(self,key):
        grounding.approve(self.h._store,key,key,'local_owner')
        grounding.close_review(self.h._store,key,_ClosureProof('review-to-reading'))

    def test_pending_and_approved_but_unclosed_comparison_cannot_expand_reading(self):
        before=self.h.state('motion-0');key=grounding.draft(self.h._store,self.proposal())
        self.assertEqual(grounding.reading(self.h._store,self.keys[0]),[])
        preview=grounding.review(self.h._store,key)
        self.assertEqual(preview['assessment']['support_status'],'common')
        self.assertNotIn('PRIVATE SOLUTION',json.dumps(preview))
        with self.assertRaises(SourceError):grounding.approve(self.h._store,key,'stale','local_owner')
        grounding.approve(self.h._store,key,key,'local_owner')
        self.assertEqual(grounding.reading(self.h._store,self.keys[0]),[])
        with self.assertRaises(ValueError):grounding.close_review(self.h._store,key,None)
        grounding.close_review(self.h._store,key,_ClosureProof('review-to-reading'))
        view=grounding.reading(self.h._store,self.keys[0]);self.assertEqual(len(view),1)
        self.assertEqual(view[0]['assessment']['support_status'],'common')
        self.assertEqual(len(view[0]['evidence']),2);self.assertEqual(self.h.state('motion-0'),before)
        self.assertEqual(self.h.attempts('motion-0'),[])

    def test_private_solution_extra_fields_and_forged_equivalence_are_refused(self):
        original=self.proposal()
        invalid=[{**original,'support_status':'common'},
            {**original,'links':[{**original['links'][0],'span_id':self.spans[0]['solutions'][0]},original['links'][1]]},
            {**original,'links':[{**original['links'][0],'anchor':'12 m'},original['links'][1]]},
            {**original,'links':[{**original['links'][0],'equivalence':'verified'},original['links'][1]]},
            {**original,'lineage':[{**original['lineage'][0],'author':'model'}]}]
        for value in invalid:
            with self.assertRaises(ValueError):grounding.draft(self.h._store,value)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM grounding_drafts').fetchone()[0],0)

    def test_changed_claim_or_source_cannot_silently_receive_common(self):
        value=self.proposal();value['normalized_text']='d = 2*v*t'
        key=grounding.draft(self.h._store,value);self.approve(key)
        self.assertEqual(grounding.reading(self.h._store,self.keys[0])[0]['assessment']['support_status'],'corroboration_unchecked')
        with patch('learning_os.ingestion.grounding.verify_document',side_effect=SourceError('source_changed')):
            with self.assertRaises(SourceError):grounding.verify_bound(self.h._store,self.keys[0])

    def test_replay_restart_and_immutable_annotations_preserve_original_rows(self):
        original=[tuple(r) for r in self.h._store.db.execute('SELECT * FROM source_spans ORDER BY id')]
        key=grounding.draft(self.h._store,self.proposal());self.assertEqual(grounding.draft(self.h._store,self.proposal()),key)
        self.approve(key);self.approve(key)
        for table in ('grounding_drafts','grounding_approvals','grounding_closures'):
            with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute('DELETE FROM '+table)
        with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute("UPDATE grounding_closures SET verified=0")
        self.h.close();self.h=Harness(self.root/'learning-os.sqlite3')
        self.assertEqual([tuple(r) for r in self.h._store.db.execute('SELECT * FROM source_spans ORDER BY id')],original)
        self.assertEqual(grounding.reading(self.h._store,self.keys[0])[0]['hash'],key)
        self.assertEqual(self.h.state('motion-0')['slots'],{})

    def test_reading_and_model_context_are_separate_boundaries(self):
        key=grounding.draft(self.h._store,self.proposal());self.approve(key)
        source=self.h.source_view('motion-0');self.assertEqual(len(source['reviewed_comparisons']),1)
        token=self.h.revoke_source('motion-0','close');self.h.start_closed('motion-0','close',_ClosureProof(token))
        with self.assertRaises(ValueError):self.h.source_view('motion-0')
        self.h.submit('motion-0','attempt',json.dumps({'production':'distance = 3 * 4 = 13 m','values':{'distance_m':'13'}}))
        from learning_os.surface.projection import build_request
        body=json.dumps(build_request(self.h,'motion-0'))
        for text in ('reviewed_comparisons','Synthetic independent','2*d','PRIVATE SOLUTION',key):self.assertNotIn(text,body)

    def test_review_delivery_records_each_statement_before_returning_public_material(self):
        key=grounding.draft(self.h._store,self.proposal())
        # Preview reads do not deliver; only deliver_review mints the exposure
        # records before the caller receives its private UI snapshot.
        view=grounding.deliver_review(self.h._store,key,'preview')
        rows=self.h._store.db.execute('SELECT package_hash,kind FROM answer_exposures').fetchall()
        self.assertEqual({r[0] for r in rows},set(self.keys));self.assertTrue(all(r[1]=='statement' for r in rows))
        self.assertNotIn('PRIVATE SOLUTION',json.dumps(view))

    def test_private_administration_cannot_reopen_a_paused_closed_source(self):
        key=grounding.draft(self.h._store,self.proposal());self.approve(key)
        token=self.h.revoke_source('motion-1','close');self.h.start_closed('motion-1','close',_ClosureProof(token))
        before=self.h.attempts('motion-1')
        for action in (lambda:grounding.candidates(self.h._store,self.keys[1],'private'),
                       lambda:grounding.deliver_review(self.h._store,key,'private'),
                       lambda:grounding.deliver_reading(self.h._store,self.keys[0],'reading'),
                       lambda:grounding.draft(self.h._store,self.proposal())):
            with self.assertRaises(SourceError):action()
        # Same concrete challenge under another source/label cannot bypass
        # source closure of the paused original attempt.
        with self.assertRaises(SourceError):grounding.candidates(self.h._store,self.keys[0],'alias')
        self.assertEqual(self.h.attempts('motion-1'),before)
        self.assertEqual(self.h._store.db.execute("SELECT count(*) FROM answer_exposures WHERE package_hash=?",(self.keys[1],)).fetchone()[0],0)

    def test_changed_verifier_binding_and_unsupported_domain_cannot_be_approved(self):
        key=grounding.draft(self.h._store,self.proposal())
        with patch('learning_os.ingestion.grounding.sha',return_value='0'*64):
            with self.assertRaises(SourceError):grounding.approve(self.h._store,key,key,'local_owner')
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM grounding_approvals').fetchone()[0],0)
        self.assertEqual(grounding.reading(self.h._store,self.keys[0]),[])
        # Extra domain/version inputs are not admitted as annotation authority.
        for name in ('domain_id','domain_version','mastery','source_visibility'):
            with self.assertRaises(ValueError):grounding.draft(self.h._store,{**self.proposal(),name:'forged'})

    def test_other_trusted_domain_is_still_not_authorized_in_this_comparison(self):
        package=spec('python_trace_v1');package['logical_id']='other-domain'
        key=draft_exercise(self.h._store,self.spans[1],package,'Preveja o traçado.','1')
        approve_exercise(self.h._store,key,key,'local_owner');close_review(self.h._store,key,_ClosureProof('review-to-reading'))
        value=self.proposal();value['links'][1]['package_hash']=key
        with self.assertRaises(SourceError):grounding.draft(self.h._store,value)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM grounding_drafts').fetchone()[0],0)


if __name__=='__main__':unittest.main()
