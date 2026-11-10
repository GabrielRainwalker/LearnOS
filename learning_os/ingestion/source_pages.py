"""Owned extraction capabilities and immutable original page/span provenance.

No human approval, model tool, learner route or mathematical authority is minted
here. English originals are kept verbatim; derivations belong to separate records.
"""
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

from learning_os.harness.evidence import encoded
from learning_os.ingestion.pdf import process_selected,read_source,CONFIG,ImportFailure

_PAGE=object()


class SourceError(ValueError):
    pass


def sha(data):
    return hashlib.sha256(data).hexdigest()


def identity(value):
    return sha(encoded(value).encode())


@dataclass(frozen=True,init=False)
class VerifiedPage:
    _metadata: str
    image: bytes
    source_path: str
    _proof: object

    def __init__(self):raise SourceError('owned_extraction_required')

    @property
    def metadata(self):return json.loads(self._metadata)


def extract_selected_page(path,poppler,source_sha256,pdf_page):
    metadata,image=process_selected(path,poppler,source_sha256,pdf_page)
    if (metadata['extractor']!=CONFIG or metadata['source_sha256']!=source_sha256
            or metadata['page_text_sha256']!=sha(metadata['text'].encode())
            or metadata['pdf_page']!=pdf_page or not image.startswith(b'\x89PNG\r\n\x1a\n')):
        raise SourceError('extraction_binding_invalid')
    result=object.__new__(VerifiedPage)
    for name,value in (('_metadata',encoded(metadata)),('image',image),
                       ('source_path',str(Path(path).resolve())),('_proof',_PAGE)):
        object.__setattr__(result,name,value)
    return result


def _require(store):
    if store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:
        raise SourceError('learning_migration_required')
    from learning_os.ingestion.v1_storage import validate_learning_schema
    validate_learning_schema(store.db)


def register_page(store,page):
    if type(page) is not VerifiedPage or getattr(page,'_proof',None) is not _PAGE:
        raise SourceError('owned_extraction_required')
    metadata=page.metadata
    # Recheck file identity before accepting the owned extraction. Never infer
    # a document match from filename, page number, or a caller-authored JSON row.
    read_source(page.source_path,metadata['source_sha256'])
    record={'source_hash':metadata['source_sha256'],'pdf_page':metadata['pdf_page'],
            'extractor_hash':identity(metadata['extractor']),'page_hash':metadata['page_text_sha256']}
    with store.lock:
        _require(store)
        with store.transaction() as db:
            previous=db.execute('SELECT hash FROM source_documents WHERE hash=?',(record['source_hash'],)).fetchone()
            if not previous:
                header={'schema':'local-document-v1','source_sha256':record['source_hash'],
                    'filename':metadata['filename'],'bytes':metadata['bytes'],'page_count':metadata['page_count'],
                    'source_path':page.source_path}
                # Only selected pages are stored in source_pages. This field is
                # intentionally empty for new document headers, not a book dump.
                db.execute('INSERT INTO source_documents VALUES(?,?,?,?,?)',
                    (record['source_hash'],metadata['filename'],encoded(header),'',b''))
            location={'source_hash':record['source_hash'],'path':page.source_path}
            db.execute('INSERT OR IGNORE INTO source_locations VALUES(?,?,?)',
                       (record['source_hash'],page.source_path,identity(location)))
            values=(record['source_hash'],record['pdf_page'],record['extractor_hash'],record['page_hash'],
                    encoded(metadata['extractor']),str(metadata['printed_page']),metadata['text'],page.image)
            row=db.execute('SELECT * FROM source_pages WHERE source_hash=? AND pdf_page=? AND extractor_hash=?',values[:3]).fetchone()
            if row and tuple(row)!=values:raise SourceError('page_registration_conflict')
            if not row:db.execute('INSERT INTO source_pages VALUES(?,?,?,?,?,?,?,?)',values)
    return record


def verify_document(store,source_hash):
    """Supervisor-only source recheck, never part of closed model projection."""
    with store.lock:
        _require(store)
        rows=store.db.execute('SELECT path,identity_hash FROM source_locations WHERE source_hash=? ORDER BY path',
                              (source_hash,)).fetchall()
        if not rows:raise SourceError('source_location_missing')
        found=False
        for row in rows:
            if identity({'source_hash':source_hash,'path':row['path']})!=row['identity_hash']:
                raise SourceError('source_location_invalid')
            try:read_source(row['path'],source_hash)
            except FileNotFoundError:continue
            except (OSError,ImportFailure):raise SourceError('source_identity_changed') from None
            found=True
        if not found:raise SourceError('source_location_missing')


def page_record(store,record):
    if type(record) is not dict or set(record)!={'source_hash','pdf_page','extractor_hash','page_hash'}:
        raise SourceError('page_binding_invalid')
    row=store.db.execute('SELECT * FROM source_pages WHERE source_hash=? AND pdf_page=? AND extractor_hash=?',
                        tuple(record[k] for k in ('source_hash','pdf_page','extractor_hash'))).fetchone()
    if not row or row['page_hash']!=record['page_hash'] or sha(row['text'].encode())!=row['page_hash']:
        raise SourceError('page_binding_invalid')
    config=json.loads(row['extractor_json'])
    if config!=CONFIG or identity(config)!=row['extractor_hash']:raise SourceError('extractor_binding_invalid')
    return dict(row)


def view_page(store,record,view_id):
    """Conservative exposure before private intake delivery, without a package.

    An unclassified original page may contain an answer. A page-selection UI
    must not claim statement-only exposure. This log is separate from H1 and
    never constitutes source approval, mastery or a new learner attempt.
    """
    if type(view_id) is not str or not 1<=len(view_id)<=128:
        raise SourceError('source_view_identity_invalid')
    with store.lock:
        _require(store)
        require_page_admin(store,record['source_hash'],record['pdf_page'])
        verify_document(store,record['source_hash'])
        with store.transaction() as db:
            page=page_record(store,record)
            values=(view_id,record['source_hash'],record['pdf_page'],record['extractor_hash'],
                    record['page_hash'],'answer_page',sha(page['image']))
            previous=db.execute('SELECT * FROM source_access_log WHERE view_id=?',(view_id,)).fetchone()
            if previous and tuple(previous)!=values:raise SourceError('source_view_replay_conflict')
            if not previous:db.execute('INSERT INTO source_access_log VALUES(?,?,?,?,?,?,?)',values)
        # Delivery happens only after the transaction committed successfully.
        return page_record(store,record)


def require_page_admin(store,source_hash,pdf_page):
    """No original-page preview can reopen a known active exercise's source."""
    from learning_os.harness.contracts import strict_json
    from learning_os.harness.reviews import active_source_records
    for row in active_source_records(store):
        if row['source_hash']!=source_hash:continue
        if row['phase']=='Input' and not row['source_revoked']:continue
        value=strict_json(row['manifest_json'])
        pages=({p['reference']['pdf_page'] for p in value['pages']} if value.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1')
               else {value['locator']['pdf_page']} if 'locator' in value else {pdf_page})
        if pdf_page in pages:raise SourceError('active_attempt_source_closed')


def register_span(store,page,kind,start,end):
    if (kind not in ('statement','reading','solution') or type(start) is not int or type(end) is not int
            or not 0<=start<end):raise SourceError('span_range_invalid')
    with store.lock:
        _require(store)
        original=page_record(store,page)
        if end>len(original['text']):raise SourceError('span_range_invalid')
        value={**page,'kind':kind,'start':start,'end':end,'span_hash':sha(original['text'][start:end].encode())}
        key=identity(value)
        with store.transaction() as db:
            db.execute('INSERT OR IGNORE INTO source_spans VALUES(?,?,?,?,?,?,?,?)',
                (key,page['source_hash'],page['pdf_page'],page['extractor_hash'],kind,start,end,value['span_hash']))
        return key


def span_record(store,key):
    with store.lock:
        _require(store)
        row=store.db.execute('SELECT * FROM source_spans WHERE id=?',(key,)).fetchone()
        if not row:raise SourceError('span_not_found')
        page=store.db.execute('SELECT * FROM source_pages WHERE source_hash=? AND pdf_page=? AND extractor_hash=?',
                             tuple(row[k] for k in ('source_hash','pdf_page','extractor_hash'))).fetchone()
        if not page:raise SourceError('page_binding_invalid')
        reference={k:page[k] for k in ('source_hash','pdf_page','extractor_hash','page_hash')}
        data=page_record(store,reference)
        if not 0<=row['start']<row['end']<=len(data['text']):raise SourceError('span_range_invalid')
        text=data['text'][row['start']:row['end']]
        value={**reference,**{k:row[k] for k in ('kind','start','end','span_hash')}}
        if sha(text.encode())!=row['span_hash'] or identity(value)!=key:raise SourceError('span_binding_invalid')
        return {'id':key,'kind':row['kind'],'source_hash':row['source_hash'],'verbatim':text,'span_hash':row['span_hash'],
                'locator':{'pdf_page':row['pdf_page'],'page_label':data['page_label'],
                    'start':row['start'],'end':row['end'],'page_text_sha256':data['page_hash'],
                    'extractor':json.loads(data['extractor_json']),'unit':'unicode_characters','end_convention':'exclusive'},
                'page_record':reference,'image_sha256':sha(data['image'])}
