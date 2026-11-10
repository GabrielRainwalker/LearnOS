"""Trusted local review operations. No model field can approve or expose a source."""
import hashlib
import json
from learning_os.harness.evidence import encoded
from learning_os.ingestion.pdf import CONFIG, PDF_SHA, TEXT_SHA, ImportFailure
from learning_os.ingestion.storage import upgrade

TRANSLATION = ('Problema. Em uma caixinha, colocaram 5 fósforos, depois 7 fósforos e, em seguida, mais 2 fósforos.\n'
               'Quantos fósforos havia ao todo na caixinha?')
H1 = 'Confira a soma, considerando um grupo de cada vez.'


def strict_library_manifest(raw):
    from learning_os.harness.contracts import strict_json
    value=strict_json(raw)
    return type(value) is dict and value.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1')


def evidence_rows(value, text):
    source_id='kiselev:'+value['source_hash']
    identity=digest(value)
    statement=identity+':statement'
    solution=identity+':solution'
    claim=identity+':parameters'
    return {
        'sources':[(source_id,value['source_hash'],'Kiselev · fonte única','exercise','unknown')],
        'source_evidence':[(statement,source_id,encoded(value['locator']),value['statement'],'prose','high','text_layer'),
            (solution,source_id,encoded({**value['locator'],'start':value['private_solution_span'][0],
             'end':value['private_solution_span'][1]}),text[value['private_solution_span'][0]:value['private_solution_span'][1]],'example','high','text_layer')],
        'source_claims':[(claim,encoded({'operands':value['operands'],'quantity':value['quantity']}),'single_source')],
        'source_links':[(claim,statement,value['statement'],'unverified')]}


def digest(value):
    return hashlib.sha256(encoded(value).encode()).hexdigest()


def import_document(store, metadata, image):
    text=metadata['text']
    if metadata['source_sha256']!=PDF_SHA:
        # A changed document has its own identity and remains pending. This
        # single-exercise importer cannot silently transfer the old approval.
        if (len(metadata['source_sha256'])!=64 or metadata['page_text_sha256']!=hashlib.sha256(text.encode()).hexdigest()
                or metadata['extractor']!=CONFIG):raise ImportFailure('extraction_mismatch')
        upgrade(store)
        with store.transaction() as db:
            db.execute('INSERT OR IGNORE INTO source_documents VALUES(?,?,?,?,?)',
                (metadata['source_sha256'],'Unreviewed source version',encoded({k:v for k,v in metadata.items() if k!='text'}),text,image))
        return metadata['source_sha256']  # no exercise package or activation authority
    if (metadata['source_sha256']!=PDF_SHA or metadata['extractor']!=CONFIG or metadata['page_text_sha256']!=TEXT_SHA
            or hashlib.sha256(text.encode()).hexdigest()!=TEXT_SHA or metadata['span']!=[338,471]
            or metadata['pdf_page']!=25 or metadata['printed_page']!='9' or not image.startswith(b'\x89PNG\r\n\x1a\n')):
        raise ImportFailure('extraction_mismatch')
    upgrade(store)
    manifest={'domain':'integer_addition_v1','source_hash':PDF_SHA,'version':1,
        'locator':{'pdf_page':25,'printed_page':'9','start':338,'end':471,'page_text_sha256':TEXT_SHA,'extractor':CONFIG},
        'statement':text[338:471],'translation':TRANSLATION,'translation_version':1,
        'translation_label':'Tradução revisada para português brasileiro; não é o original',
        'operands':[5,7,2],'quantity':'total_matches','unit':'fósforos','hint_H1':H1,
        'support_status':'single_source','lineage':'unknown','source_kind':'adapted_worked_example',
        'answer_key':'absent','private_solution_span':[472,len(text)],
        'preview_sha256':hashlib.sha256(image).hexdigest()}
    identity=digest(manifest)
    with store.transaction() as db:
        db.execute('INSERT OR IGNORE INTO source_documents VALUES(?,?,?,?,?)',
            (PDF_SHA,metadata['filename'],encoded({k:v for k,v in metadata.items() if k!='text'}),text,image))
        if db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
            db.execute('INSERT OR IGNORE INTO exercise_packages(hash,source_hash,version,manifest_json,exercise_key) VALUES(?,?,?,?,?)',
                (identity,PDF_SHA,1,encoded(manifest),'kiselev-p25-addition'))
        else:
            db.execute('INSERT OR IGNORE INTO exercise_packages(hash,source_hash,version,manifest_json) VALUES(?,?,?,?)',
                (identity,PDF_SHA,1,encoded(manifest)))
        if not db.execute('SELECT 1 FROM source_derivations WHERE package_hash=?',(identity,)).fetchone():
            db.execute('INSERT INTO source_derivations(package_hash,kind,text,parent_json,reviewer) VALUES(?,?,?,?,?)',
                (identity,'translation_pt_BR',TRANSLATION,encoded(manifest['locator']),'pending'))
    return identity


def package(store, identity, *, approved=True):
    row=store.db.execute('SELECT * FROM exercise_packages WHERE hash=?',(identity,)).fetchone()
    if (row and store.db.execute('SELECT version FROM metadata').fetchone()[0]==5
            and strict_library_manifest(row['manifest_json'])):
        from learning_os.ingestion.library import library_package
        return library_package(store,identity,approved=approved)
    if not row or row['revoked'] or (approved and not row['approved']): raise ImportFailure('package_not_approved')
    return _validated_record(store,row,approved=approved)


def _validated_record(store, row, *, approved):
    """Integrity only; migration may inspect a retained revoked package.

    This does not authorize delivery: package() retains its original guards.
    Approval and revocation flags are never changed by the migration.
    """
    identity=row['hash']
    value=json.loads(row['manifest_json'])
    source=store.db.execute('SELECT * FROM source_documents WHERE hash=?',(row['source_hash'],)).fetchone()
    if (digest(value)!=identity or value['source_hash']!=PDF_SHA or value['locator']['page_text_sha256']!=TEXT_SHA
            or value['domain']!='integer_addition_v1' or value['operands']!=[5,7,2] or value['hint_H1']!=H1
            or value['quantity']!='total_matches'
            or not source or hashlib.sha256(source['page_text'].encode()).hexdigest()!=TEXT_SHA
            or source['page_text'][338:471]!=value['statement']
            or hashlib.sha256(source['image']).hexdigest()!=value['preview_sha256']):
        raise ImportFailure('source_not_authorized')
    if 'exercise_key' in row.keys() and row['exercise_key']!='kiselev-p25-addition':
        raise ImportFailure('source_not_authorized')
    if approved:
        review=store.db.execute('SELECT * FROM package_reviews WHERE package_hash=?',(identity,)).fetchone()
        if not review or review['manifest_hash']!=identity: raise ImportFailure('package_not_approved')
        for table, rows in evidence_rows(value,source['page_text']).items():
            for expected in rows:
                if table=='source_links':
                    actual=store.db.execute('SELECT * FROM source_links WHERE claim_id=? AND evidence_id=?',expected[:2]).fetchone()
                else: actual=store.db.execute('SELECT * FROM '+table+' WHERE id=?',(expected[0],)).fetchone()
                if actual is None or tuple(actual)!=expected: raise ImportFailure('source_not_authorized')
    return value


def review(store, identity):
    value=package(store,identity,approved=False)
    # No solution or page text in this public review descriptor.
    result={k:value[k] for k in ('statement','translation','translation_label','locator','source_kind','answer_key')}
    result['translation_label']='Proposta de tradução para português brasileiro; não é o original'
    return result


def expose(store, identity, kind, request_id):
    if kind not in ('statement','answer_page','worked_solution') or not isinstance(request_id,str) or not request_id:
        raise ImportFailure('invalid_exposure')
    with store.transaction() as db:
        value=package(store,identity,approved=False)
        old=db.execute('SELECT package_hash,kind FROM answer_exposures WHERE request_id=?',(request_id,)).fetchone()
        if old and tuple(old)!=(identity,kind): raise ImportFailure('conflicting_exposure_replay')
        db.execute('INSERT OR IGNORE INTO answer_exposures(package_hash,kind,request_id) VALUES(?,?,?)',(identity,kind,request_id))
        if db.execute('SELECT version FROM metadata').fetchone()[0]==5:
            from learning_os.ingestion.library import delivery_footprints
            exposure_id=db.execute('SELECT id FROM answer_exposures WHERE request_id=?',(request_id,)).fetchone()[0]
            delivery_footprints(store,value,exposure_id,kind)


def private_view(store, identity, kind, request_id):
    # Commit exposure BEFORE retrieving any answer-bearing response bytes.
    expose(store,identity,kind,request_id)
    value=package(store,identity,approved=False)
    row=store.db.execute('SELECT page_text,image FROM source_documents WHERE hash=?',(value['source_hash'],)).fetchone()
    if kind=='answer_page': return row['image']
    if kind=='worked_solution': return row['page_text'][value['private_solution_span'][0]:value['private_solution_span'][1]]
    raise ImportFailure('private_view_refused')


def approve(store, identity, reviewed_hash, reviewer='local_owner'):
    if reviewed_hash!=identity or reviewer!='local_owner': raise ImportFailure('review_binding_mismatch')
    with store.transaction() as db:
        package(store,identity,approved=False)
        if not db.execute("SELECT 1 FROM answer_exposures WHERE package_hash=? AND kind='answer_page'",(identity,)).fetchone():
            raise ImportFailure('original_page_review_required')
        old=db.execute('SELECT manifest_hash FROM package_reviews WHERE package_hash=?',(identity,)).fetchone()
        if old:
            if old[0]!=identity: raise ImportFailure('review_binding_mismatch')
            return
        db.execute('UPDATE source_derivations SET reviewer=? WHERE package_hash=?',(reviewer,identity))
        db.execute('INSERT INTO package_reviews VALUES(?,?,?)',(identity,identity,reviewer))
        db.execute('INSERT INTO review_closures VALUES(?,0)',(identity,))
        value=package(store,identity,approved=False)
        text=db.execute('SELECT page_text FROM source_documents WHERE hash=?',(value['source_hash'],)).fetchone()[0]
        for table,rows in evidence_rows(value,text).items():
            for row in rows:
                db.execute('INSERT OR IGNORE INTO '+table+' VALUES('+','.join('?' for _ in row)+')',row)
        db.execute('UPDATE exercise_packages SET approved=1 WHERE hash=?',(identity,))


def exposed(store, identity):
    if store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
        from learning_os.harness.exercise_catalog import exposure_kinds
        row=store.db.execute('SELECT exercise_key FROM exercise_packages WHERE hash=?',(identity,)).fetchone()
        if not row:raise ImportFailure('source_not_authorized')
        return any(kind in ('answer_page','worked_solution') for kind in exposure_kinds(store,row[0]))
    # Preserve exposure across versions of this single imported item.
    return bool(store.db.execute("SELECT 1 FROM answer_exposures WHERE kind IN ('answer_page','worked_solution') LIMIT 1").fetchone())


def close_review(store,identity,proof):
    from learning_os.harness.session_lifecycle import _ClosureProof
    if type(proof) is not _ClosureProof or proof.token!='review-to-reading':
        raise ImportFailure('review_context_closure_unverified')
    with store.transaction() as db:
        package(store,identity)
        db.execute('UPDATE review_closures SET verified=1 WHERE package_hash=?',(identity,))


def require_review_closed(store,identity):
    row=store.db.execute('SELECT verified FROM review_closures WHERE package_hash=?',(identity,)).fetchone()
    if not row or row[0]!=1:raise ImportFailure('review_context_closure_unverified')
