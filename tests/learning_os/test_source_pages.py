"""Bounded actual PDF extraction, immutable spans and no automatic approval."""
import hashlib
import io
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.harness.policy import Harness
from learning_os.ingestion.storage import upgrade,upgrade_catalog
from learning_os.ingestion.v1_storage import upgrade_learning
from learning_os.ingestion.source_pages import (extract_selected_page,register_page,register_span,
    span_record,VerifiedPage,SourceError)

POPPLER=Path(r'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdftoppm.exe')


class SourcePageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from reportlab.pdfgen import canvas
        cls.temp=tempfile.TemporaryDirectory(prefix='learning-os-selected-source-');cls.addClassCleanup(cls.temp.cleanup)
        cls.source=Path(cls.temp.name)/'synthetic-source.pdf'
        stream=io.BytesIO();c=canvas.Canvas(stream)
        for text in ('EXERCISE: Add 3 and 8 counters.','SYNTHETIC SECOND PAGE'):
            c.drawString(20,700,text);c.showPage()
        c.save();cls.raw=stream.getvalue();cls.source.write_bytes(cls.raw)
        cls.sha=hashlib.sha256(cls.raw).hexdigest()
        cls.page=extract_selected_page(cls.source,POPPLER,cls.sha,1)

    def setUp(self):
        self.temp_db=tempfile.TemporaryDirectory(prefix='learning-os-source-page-state-');self.addCleanup(self.temp_db.cleanup)
        self.h=Harness(Path(self.temp_db.name)/'learning-os.sqlite3');self.addCleanup(self.h.close)
        self.h.begin_complete('p');upgrade(self.h._store);upgrade_catalog(self.h._store);upgrade_learning(self.h._store)

    def test_actual_owned_extraction_has_hash_bound_original_text_and_page(self):
        record=register_page(self.h._store,self.page)
        self.assertEqual(record['source_hash'],self.sha)
        self.assertEqual(record['pdf_page'],1)
        self.assertIn('EXERCISE: Add 3 and 8 counters.',self.page.metadata['text'])
        self.assertNotIn('SECOND PAGE',self.page.metadata['text'])
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_pages').fetchone()[0],1)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM exercise_packages').fetchone()[0],0)

    def test_json_cannot_impersonate_a_verified_extraction(self):
        with self.assertRaises(SourceError):VerifiedPage()
        with self.assertRaises(SourceError):register_page(self.h._store,self.page.metadata)

    def test_verbatim_span_uses_exclusive_original_offsets_without_normalization(self):
        page=register_page(self.h._store,self.page);original=self.page.metadata['text']
        start=original.index('Add');end=original.index('counters.')+len('counters.')
        identity=register_span(self.h._store,page,'statement',start,end)
        data=span_record(self.h._store,identity)
        self.assertEqual(data['verbatim'],original[start:end])
        self.assertEqual(data['span_hash'],hashlib.sha256(original[start:end].encode()).hexdigest())
        self.assertEqual(data['locator']['start'],start);self.assertEqual(data['locator']['end'],end)
        self.assertNotIn('printed_page',data['locator'])

    def test_invalid_ranges_kinds_and_forged_page_bindings_are_rejected(self):
        page=register_page(self.h._store,self.page)
        for start,end in ((True,4),(-1,4),(4,4),(0,1000000)):
            with self.assertRaises(SourceError):register_span(self.h._store,page,'statement',start,end)
        with self.assertRaises(SourceError):register_span(self.h._store,page,'approved',0,3)
        with self.assertRaises(SourceError):register_span(self.h._store,{**page,'page_hash':'0'*64},'statement',0,3)

    def test_duplicate_registration_is_idempotent_and_records_are_immutable(self):
        page=register_page(self.h._store,self.page)
        self.assertEqual(register_page(self.h._store,self.page),page)
        a=register_span(self.h._store,page,'statement',0,3)
        self.assertEqual(register_span(self.h._store,page,'statement',0,3),a)
        for sql in ('UPDATE source_pages SET text="forged"','DELETE FROM source_pages',
                    'UPDATE source_spans SET start=1','DELETE FROM source_spans'):
            with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute(sql)

    def test_changed_original_requires_new_source_identity(self):
        copied=Path(self.temp_db.name)/'changed.pdf';copied.write_bytes(self.raw+b'changed')
        with self.assertRaises(ValueError):extract_selected_page(copied,POPPLER,self.sha,1)
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM source_documents').fetchone()[0],0)

    def test_secret_paths_and_invalid_identity_are_refused_before_open(self):
        for path,sha in ((Path('relative.pdf'),self.sha),
            (Path('C:/SYNTHETIC/profiles/learning-os/private.pdf'),self.sha),(self.source,'not-a-hash')):
            with patch('pathlib.Path.open',side_effect=AssertionError('must not open')):
                with self.assertRaises(ValueError):extract_selected_page(path,POPPLER,sha,1)

    def test_unreviewed_mutable_metadata_copy_cannot_change_the_extraction(self):
        copy=self.page.metadata;copy['text']='FORGED';copy['pdf_page']=2
        data=register_page(self.h._store,self.page)
        self.assertEqual(data['pdf_page'],1)
        self.assertNotEqual(self.page.metadata['text'],'FORGED')

    def test_registered_original_is_rechecked_without_releasing_or_replacing_it(self):
        from learning_os.ingestion.source_pages import verify_document
        register_page(self.h._store,self.page);verify_document(self.h._store,self.sha)
        with patch('learning_os.ingestion.source_pages.read_source',side_effect=ImportError('not used')):
            # Resolving a span is intentionally SQL-only for closed workers.
            key=register_span(self.h._store,register_page_reference(self.page),'statement',0,3)
            self.assertTrue(span_record(self.h._store,key)['verbatim'])


def register_page_reference(page):
    from learning_os.ingestion.source_pages import identity
    data=page.metadata
    return {'source_hash':data['source_sha256'],'pdf_page':data['pdf_page'],
            'extractor_hash':identity(data['extractor']),'page_hash':data['page_text_sha256']}


if __name__=='__main__':unittest.main()
