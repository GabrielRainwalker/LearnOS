"""Local-only provenance tests. No purchased text is embedded in this repository."""
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.ingestion.pdf import extract, read_source, PDF_SHA, ImportFailure
from learning_os.ingestion.catalog import import_document, package, approve, expose, private_view, exposed,close_review
from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.domains.arithmetic import verify, H1

SOURCE=Path(r'D:\4. Arquivos\BIBLIOTECA\LIVROS\MATEMATICA\Kiselev_Systematic_Course_of_Arithmetic.pdf')


class ArithmeticTests(unittest.TestCase):
    def test_exact_integer_and_supported_representation(self):
        self.assertEqual(verify({'total_matches':14},'7 + 2 + 5 = 14').status,'correct')
        self.assertEqual(verify({'total_matches':13},'5 + 7 + 2 = 13').status,'incorrect')
        self.assertEqual(verify({}).status,'incomplete')
        self.assertEqual(verify({'total_matches':14},'pending').status,'incomplete')

    def test_invented_operands_and_code_are_not_supported(self):
        for text in ('1 + 11 + 2 = 14','__import__("os") = 14','14 = 14','5+7+2 = 13'):
            self.assertFalse(verify({'total_matches':14},text).checks.get('representation',True))

    def test_numeric_contract(self):
        for value in (True,14.0,'1e1','14.0','-1','NaN',None,1000001):
            with self.assertRaises(ValueError): verify({'total_matches':value})
        with self.assertRaises(ValueError): verify({'theta_deg':14})


class IngestionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Availability is mandatory for certification of this specific source; no skip.
        cls.raw=read_source(SOURCE)
        cls.metadata=extract(cls.raw)

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.h=Harness(Path(self.temp.name)/'core.db')
        self.addCleanup(lambda:self.h.close())
        self.identity=import_document(self.h._store,self.metadata,b'\x89PNG\r\n\x1a\nSYNTHETIC_PRIVATE_PREVIEW')

    def approve(self):
        private_view(self.h._store,self.identity,'answer_page','page-review')
        approve(self.h._store,self.identity,self.identity)
        close_review(self.h._store,self.identity,_ClosureProof('review-to-reading'))

    def start(self):
        self.approve();self.h.begin_imported('arith',self.identity)
        token=self.h.revoke_source('arith','close')
        self.h.start_closed('arith','close',_ClosureProof(token))

    def test_source_identity_offsets_and_extractor(self):
        self.assertEqual(hashlib.sha256(self.raw).hexdigest(),PDF_SHA)
        self.assertEqual(self.metadata['printed_page'],'9')
        self.assertEqual(self.metadata['span'],[338,471])
        manifest=package(self.h._store,self.identity,approved=False)
        self.assertEqual(manifest['statement'],self.metadata['text'][338:471])
        self.assertNotIn('There were',manifest['statement'])
        self.assertEqual(manifest['locator']['extractor']['normalization'],'none')

    def test_only_selected_page_is_persisted(self):
        row=self.h._store.db.execute('SELECT page_text FROM source_documents').fetchone()
        self.assertEqual(row[0],self.metadata['text'])
        self.assertEqual(self.h._store.db.execute('SELECT COUNT(*) FROM source_documents').fetchone()[0],1)

    def test_modified_pdf_and_offsets_rejected(self):
        with self.assertRaises(ImportFailure): extract(self.raw+b'changed')
        with self.assertRaises(ImportFailure): import_document(self.h._store,{**self.metadata,'span':[0,471]},b'PNG')

    def test_changed_document_is_new_pending_identity_never_reapproved(self):
        self.approve()
        raw=self.raw+b'\n% altered local version\n'
        sha=hashlib.sha256(raw).hexdigest()
        metadata=extract(raw,expected=sha,page=25,canonical=False)
        identity=import_document(self.h._store,metadata,b'synthetic preview')
        self.assertEqual(identity,sha)
        self.assertIsNotNone(self.h._store.db.execute('SELECT 1 FROM source_documents WHERE hash=?',(sha,)).fetchone())
        with self.assertRaises(ImportFailure):package(self.h._store,identity)
        self.assertEqual(package(self.h._store,self.identity)['source_hash'],PDF_SHA)

    def test_synthetic_text_pdf_and_blank_page(self):
        from reportlab.pdfgen import canvas
        stream=io.BytesIO(); c=canvas.Canvas(stream);c.drawString(20,700,'SYNTHETIC: three groups of counters.');c.showPage();c.save()
        raw=stream.getvalue()
        data=extract(raw,expected=hashlib.sha256(raw).hexdigest(),page=1,canonical=False)
        self.assertIn('SYNTHETIC',data['text'])
        with self.assertRaises(ImportFailure): extract(b'not a pdf',expected=hashlib.sha256(b'not a pdf').hexdigest(),page=1,canonical=False)

    def test_unreviewed_and_stale_approval_denied(self):
        with self.assertRaises(ImportFailure): self.h.begin_imported('a',self.identity)
        with self.assertRaises(ImportFailure): approve(self.h._store,self.identity,self.identity)
        with self.assertRaises(ImportFailure): approve(self.h._store,self.identity,'stale')

    def test_approval_without_review_browser_closure_blocks_restart(self):
        private_view(self.h._store,self.identity,'answer_page','review')
        approve(self.h._store,self.identity,self.identity)
        path=self.h._store.db.execute('PRAGMA database_list').fetchone()[2]
        self.h.close();self.h=Harness(path)
        with self.assertRaises(ImportFailure):self.h.begin_imported('arith',self.identity)
        with self.assertRaises(ImportFailure):close_review(self.h._store,self.identity,{'token':'review-to-reading'})
        self.assertEqual(self.h._store.db.execute('SELECT COUNT(*) FROM exercises').fetchone()[0],0)

    def test_statement_page_and_deliberate_solution_exposure_distinct(self):
        expose(self.h._store,self.identity,'statement','statement')
        self.assertFalse(exposed(self.h._store,self.identity))
        page=private_view(self.h._store,self.identity,'answer_page','page')
        self.assertTrue(page.startswith(b'\x89PNG'))
        self.assertTrue(exposed(self.h._store,self.identity))
        private_view(self.h._store,self.identity,'worked_solution','solution')
        kinds=[r[0] for r in self.h._store.db.execute('SELECT kind FROM answer_exposures ORDER BY id')]
        self.assertEqual(kinds,['statement','answer_page','worked_solution'])

    def test_exposure_commits_before_content_lookup_failure(self):
        from unittest.mock import patch
        original=package
        count=0
        def fail_after_capture(*args,**kwargs):
            nonlocal count
            count+=1
            if count==2:raise ImportFailure('delivery_failed')
            return original(*args,**kwargs)
        with patch('learning_os.ingestion.catalog.package',side_effect=fail_after_capture):
            with self.assertRaises(ImportFailure):private_view(self.h._store,self.identity,'answer_page','failed-delivery')
        self.assertTrue(exposed(self.h._store,self.identity))

    def test_reimport_and_approval_are_idempotent_and_immutable(self):
        self.approve();approve(self.h._store,self.identity,self.identity)
        self.assertEqual(import_document(self.h._store,self.metadata,b'\x89PNG\r\n\x1a\nSYNTHETIC_PRIVATE_PREVIEW'),self.identity)
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError):
            self.h._store.db.execute('UPDATE exercise_packages SET manifest_json=?',('{}',))

    def test_translation_is_separate_and_reviewed(self):
        self.approve()
        row=self.h._store.db.execute('SELECT kind,text,reviewer FROM source_derivations').fetchone()
        self.assertEqual(row['kind'],'translation_pt_BR')
        self.assertEqual(row['reviewer'],'local_owner')
        self.assertNotEqual(row['text'],self.metadata['text'][338:471])

    def test_approved_translation_and_exposure_are_immutable(self):
        import sqlite3
        self.approve()
        for statement in ("UPDATE source_derivations SET text='invented'",'DELETE FROM source_derivations',
                          'DELETE FROM answer_exposures',"UPDATE answer_exposures SET kind='statement'"):
            with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute(statement)

    def test_source_closure_required_and_stale_source_denied(self):
        self.approve();self.h.begin_imported('arith',self.identity)
        self.h.source_view('arith')
        token=self.h.revoke_source('arith','close')
        with self.assertRaises(ValueError): self.h.start_closed('arith','close',None)
        with self.assertRaises(ValueError): self.h.source_view('arith')
        self.h.start_closed('arith','close',_ClosureProof(token))
        with self.assertRaises(ValueError): self.h.source_view('arith')

    def test_exposed_success_does_not_grant_independent_evidence(self):
        self.start()
        a=self.h.submit('arith','correct',json.dumps({'production':'5 + 7 + 2 = 14','values':{'total_matches':14}}))
        self.assertFalse(a['eligible']);self.assertTrue(a['unaided'])
        self.assertEqual(self.h.state('arith')['slots'],{})
        self.assertEqual(self.h.complete_summary('arith')['result'],'answer_exposed_numerical_success')
        self.assertEqual(a['hint_level'],'none')

    def test_incomplete_identity_and_restart_exposure(self):
        self.start()
        a=self.h.submit('arith','partial',json.dumps({'production':'pending','values':{}}))
        path=self.h._store.db.execute('PRAGMA database_list').fetchone()[2]
        self.h.close();self.h=Harness(path)
        b=self.h.submit('arith','complete',json.dumps({'production':'5+7+2 = 14','values':{'total_matches':'14'}}))
        self.assertEqual(a['id'],b['id']);self.assertFalse(b['eligible'])
        self.assertTrue(self.h.answer_exposed('arith'))

    def test_only_one_h1_and_assisted_retry(self):
        self.start()
        first=self.h.submit('arith','wrong',json.dumps({'production':'5+7+2 = 13','values':{'total_matches':13}}))
        self.assertEqual(self.h.complete_choices('arith'),['stop','hint:H1'])
        turn={'phase':'Diagnose','action_kind':'hint','instruction':H1,'hint_level':'H1','source_visibility':'hidden','diagnosis':'sem_execucao'}
        self.assertEqual(self.h.propose('arith','hint',turn).status,'accepted')
        retry={**turn,'phase':'Intervene','action_kind':'retry','instruction':self.h.canonical('arith','retry')}
        self.assertEqual(self.h.propose('arith','retry',retry).status,'accepted')
        a=self.h.submit('arith','fix',json.dumps({'production':'5+7+2 = 14','values':{'total_matches':14}}))
        self.assertEqual(a['parent_id'],first['id']);self.assertFalse(a['eligible'])
        self.assertEqual(self.h.complete_summary('arith')['result'],'assisted_correction')

    def test_invalid_work_cannot_authorize_execution_hint(self):
        self.start()
        self.h.submit('arith','bad',json.dumps({'production':'14 = 14','values':{'total_matches':14}}))
        self.assertEqual(self.h.complete_choices('arith'),['stop'])
        self.assertEqual(self.h.complete_summary('arith')['result'],'unsupported_gap')

    def test_revoked_package_and_corrupt_source_fail_closed(self):
        self.start()
        self.h._store.db.execute('UPDATE exercise_packages SET revoked=1')
        with self.assertRaises(ValueError): self.h.verify_sources('arith')

    def test_missing_or_corrupted_evidence_denies_attempt_capture(self):
        self.start()
        self.h._store.db.execute('DELETE FROM source_links')
        with self.assertRaises(ValueError):self.h.submit('arith','bad',json.dumps({'production':'5+7+2=14','values':{'total_matches':14}}))
        self.assertEqual(self.h.attempts('arith')[0]['production'],'')

    def test_coexisting_ponder_source_view_does_not_include_imported_solution(self):
        self.approve();self.h.begin_complete('ponder')
        view=self.h.source_view('ponder')
        self.assertEqual(len(view['evidence']),2)
        self.assertFalse(any(e['modality']=='example' for e in view['evidence']))

    def test_shared_surface_journal_does_not_reuse_ponder_nonce_or_receipt(self):
        from learning_os.surface.session import SurfaceSession
        self.approve()
        path=self.h._store.db.execute('PRAGMA database_list').fetchone()[2]
        journal=Path(self.temp.name)/'surface.db'
        ponder=SurfaceSession(path,journal,None,complete=True)
        self.addCleanup(ponder.close)
        token=ponder.harness.revoke_source(ponder.session_id,'p-close')
        ponder.harness.start_closed(ponder.session_id,'p-close',_ClosureProof(token))
        ponder.operate(ponder.snapshot()['request_id'],'attempt',json.dumps({'production':'M4 pending','values':{}}))
        nonce=ponder.snapshot()['request_id']
        arithmetic=SurfaceSession(path,journal,None,complete=True,package_hash=self.identity)
        try:
            self.assertNotEqual(arithmetic.snapshot()['request_id'],nonce)
            self.assertIsNone(arithmetic.progress()['last_receipt'])
            with self.assertRaises(ValueError):arithmetic.operate(nonce,'continue')
            with self.assertRaises(ValueError):arithmetic._admit_receipt({'status':'accepted','instruction':ponder.harness.canonical(ponder.session_id,'hint','H2')})
            self.assertEqual(ponder.progress()['last_receipt'],{'status':'incomplete'})
        finally:arithmetic.close()

    def test_authorized_ids_reject_literal_extra_fields_and_other_hints(self):
        from learning_os.surface.projection import build_request
        from learning_os.surface.instruction_selection import project,resolve
        self.start();self.h.submit('arith','bad',json.dumps({'production':'5+7+2=13','values':{'total_matches':13}}))
        request=project(build_request(self.h,'arith'))
        turn=resolve({'instruction_id':'hint:H1','diagnosis':'sem_execucao'},request)
        self.assertEqual(turn.instruction,H1)
        for args in ({'instruction_id':'hint:H4','diagnosis':'sem_execucao'},
                     {'instruction_id':'hint:H1','diagnosis':'sem_execucao','instruction':'invented'},
                     {'instruction_id':'reveal','diagnosis':'none'},
                     {'instruction':'arbitrary','diagnosis':'sem_execucao'}):
            with self.assertRaises(ValueError):resolve(args,request)

    def test_active_actions_encryption_and_empty_text_are_unsupported(self):
        from pypdf import PdfWriter
        from pypdf.generic import DictionaryObject,NameObject,TextStringObject
        for kind in ('empty','script','encrypted'):
            w=PdfWriter();w.add_blank_page(width=100,height=100)
            if kind=='script':w._root_object[NameObject('/OpenAction')]=DictionaryObject({NameObject('/S'):NameObject('/JavaScript'),NameObject('/JS'):TextStringObject('SOURCE_SENTINEL')})
            if kind=='encrypted':w.encrypt('synthetic-password')
            buf=io.BytesIO();w.write(buf);raw=buf.getvalue()
            with self.assertRaises(ImportFailure):extract(raw,expected=hashlib.sha256(raw).hexdigest(),page=1,canonical=False)

    def test_unapproved_source_page_does_not_make_model_context(self):
        from learning_os.surface.projection import build_request
        self.start()
        raw=json.dumps(build_request(self.h,'arith'))
        self.assertNotIn(self.metadata['text'][338:471],raw)
        self.assertNotIn('There were',raw)
        self.assertNotIn('14',raw)
        self.assertNotIn('translation',raw)

    def test_draft_cannot_set_exposure_or_use_other_domain_fields(self):
        self.start()
        for data in ({'revision':0,'production':'pending','values':{'theta_deg':'1'}},
                     {'revision':0,'production':'pending','values':{},'prior_answer_exposure':False}):
            with self.assertRaises(ValueError):self.h.save_draft('arith','draft',data)
        self.assertTrue(self.h.answer_exposed('arith'))


if __name__=='__main__':unittest.main()
