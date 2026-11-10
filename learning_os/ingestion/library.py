"""Human-reviewed exercise manifests over immutable original page spans.

Trusted domain code checks answers. This module never generates source content,
approves a translation on behalf of a human, creates mastery or calls a model.
"""
import json
import sqlite3
from dataclasses import asdict

from learning_os.harness.evidence import encoded
from learning_os.harness.contracts import strict_json,ContractError
from learning_os.domains.extended_packs import build_pack
from learning_os.ingestion.source_pages import (SourceError,span_record,page_record,identity,sha,_require)

FIELDS={'schema','version','source_hash','source_filename','spans','translation','domain_spec',
        'domain_hash','pages','printed_page'}
SCHEMAS=('reviewed-exercise-v1','reviewed-derived-practice-v1')


def _spans(store,value):
    if (type(value) is not dict or set(value)!={'statement','reading','solutions'}
            or type(value['statement']) is not str or type(value['reading']) is not list
            or type(value['solutions']) is not list or len(value['reading'])>4 or len(value['solutions'])>4):
        raise SourceError('exercise_spans_invalid')
    keys=[value['statement'],*value['reading'],*value['solutions']]
    if len(keys)!=len(set(keys)):raise SourceError('exercise_spans_invalid')
    records=[span_record(store,k) for k in keys]
    if (records[0]['kind']!='statement' or len(records[0]['verbatim'])>4000
            or any(s['kind']!='reading' for s in records[1:1+len(value['reading'])])
            or any(s['kind']!='solution' for s in records[1+len(value['reading']):])
            or len({s['source_hash'] for s in records})!=1):raise SourceError('exercise_spans_invalid')
    public=records[:1+len(value['reading'])];private=records[1+len(value['reading']):]
    for a in public:
        for b in private:
            if (a['locator']['pdf_page']==b['locator']['pdf_page']
                    and max(a['locator']['start'],b['locator']['start'])<min(a['locator']['end'],b['locator']['end'])):
                raise SourceError('solution_overlap_refused')
    pages={encoded(s['page_record']):{'reference':s['page_record'],'image_sha256':s['image_sha256']} for s in records}
    if len(pages)>2:raise SourceError('exercise_page_limit')
    return records,[pages[k] for k in sorted(pages)]


def _pack(spec):
    try:return build_pack(spec)
    except (ValueError,TypeError,KeyError):raise SourceError('domain_package_not_supported') from None


def draft_exercise(store,spans,domain_spec,translation,printed_page=None,*,version=1,translation_version=1):
    if (type(version) is not int or version<1 or type(translation_version) is not int or translation_version<1
            or type(translation) is not str or not translation.strip() or len(translation)>4000
            or (printed_page is not None and (type(printed_page) is not str or not 1<=len(printed_page)<=32))):
        raise SourceError('exercise_derivation_invalid')
    with store.lock:
        _require(store);pack=_pack(domain_spec);records,pages=_spans(store,spans)
        source_hash=records[0]['source_hash']
        filename=store.db.execute('SELECT filename FROM source_documents WHERE hash=?',(source_hash,)).fetchone()[0]
        parent={'statement_span':spans['statement'],'translation_version':translation_version}
        value={'schema':'reviewed-exercise-v1','version':version,'source_hash':source_hash,'source_filename':filename,
            'spans':spans,'translation':{'sha256':sha(translation.encode()),'version':translation_version},
            'domain_spec':domain_spec,'domain_hash':pack.contract_hash,'pages':pages,'printed_page':printed_page}
        key=identity(value)
        with store.transaction() as db:
            old=db.execute('SELECT hash FROM exercise_packages WHERE source_hash=? AND exercise_key=? AND version=?',
                           (source_hash,pack.logical_id,version)).fetchone()
            if old:
                if old[0]!=key:raise SourceError('exercise_version_conflict')
                library_package(store,key,approved=False);return key
            db.execute('INSERT INTO exercise_packages VALUES(?,?,?,?,0,0,?)',
                       (key,source_hash,version,encoded(value),pack.logical_id))
            db.execute('INSERT INTO source_derivations(package_hash,kind,text,parent_json,reviewer) VALUES(?,?,?,?,?)',
                       (key,'translation_pt_BR',translation,encoded(parent),'pending'))
            from learning_os.harness.exercise_catalog import _insert_entries
            _insert_entries(db,[descriptor(value,key)])
        return key


def descriptor(value,key):
    pack=_pack(value['domain_spec']);target=pack.target()
    subject,topic={'integer_addition_v2':('Matemática','Adição inteira'),
        'uniform_motion_v1':('Física','Movimento uniforme'),
        'python_trace_v1':('Programação','Traçado de referência Python')}[pack.domain_id]
    result={'logical_id':pack.logical_id,'package_hash':key,'source_hash':value['source_hash'],
        'source_version':value['version'],'domain_id':pack.domain_id,'domain_version':pack.version,
        'domain_hash':pack.contract_hash,'source_kind':'reviewed_exercise','target_id':target.target_id,'item_id':target.item_id,
        'subject':subject,'topic':topic,'title':topic+' · '+pack.logical_id,'activity_type':pack.activity_type,
        'domain_spec':value['domain_spec']}
    if value['schema']=='reviewed-derived-practice-v1':
        result['title']='Prática gerada · '+topic+' · '+pack.logical_id
    return {'catalog_id':identity(result),**result}


def library_package(store,key,*,approved=True,_catalog_integrity=False):
    with store.lock:
        _require(store)
        row=store.db.execute('SELECT * FROM exercise_packages WHERE hash=?',(key,)).fetchone()
        if not row or (row['revoked'] and not _catalog_integrity) or (approved and row['approved']!=1):raise SourceError('package_not_approved')
        value=strict_json(row['manifest_json'])
        if type(value) is not dict:raise SourceError('exercise_manifest_invalid')
        fields=FIELDS|{'derivation'} if value.get('schema')=='reviewed-derived-practice-v1' else FIELDS
        if (type(value) is not dict or set(value)!=fields or value['schema'] not in SCHEMAS
                or identity(value)!=key or value['source_hash']!=row['source_hash'] or value['version']!=row['version']):
            raise SourceError('exercise_manifest_invalid')
        pack=_pack(value['domain_spec'])
        if value['domain_hash']!=pack.contract_hash or row['exercise_key']!=pack.logical_id:
            raise SourceError('domain_binding_mismatch')
        records,pages=_spans(store,value['spans'])
        if records[0]['source_hash']!=value['source_hash'] or value['pages']!=pages:
            raise SourceError('exercise_source_binding_invalid')
        parent={'statement_span':value['spans']['statement'],'translation_version':value['translation']['version']}
        derived=store.db.execute("SELECT text,parent_json FROM source_derivations WHERE package_hash=? AND kind='translation_pt_BR'",(key,)).fetchall()
        if (len(derived)!=1 or sha(derived[0]['text'].encode())!=value['translation']['sha256']
                or strict_json(derived[0]['parent_json'])!=parent):raise SourceError('translation_binding_invalid')
        document=store.db.execute('SELECT filename FROM source_documents WHERE hash=?',(value['source_hash'],)).fetchone()
        if not document or document[0]!=value['source_filename']:raise SourceError('document_binding_invalid')
        if value['schema']=='reviewed-derived-practice-v1':
            from learning_os.ingestion.derived_practice import validate
            validate(store,value,catalog_integrity=_catalog_integrity)
            generated=store.db.execute("SELECT text,parent_json FROM source_derivations WHERE package_hash=? AND kind='generated_practice_pt_BR'",(key,)).fetchall()
            if (len(generated)!=1 or generated[0]['text']!=value['derivation']['statement']
                    or strict_json(generated[0]['parent_json'])!=value['derivation']):raise SourceError('derived_record_invalid')
        if row['approved']:
            review=store.db.execute('SELECT manifest_hash,reviewer FROM package_reviews WHERE package_hash=?',(key,)).fetchone()
            if not review or tuple(review)!=(key,'local_owner'):raise SourceError('review_binding_invalid')
            for table,rows in evidence_rows(value,key,records).items():
                for expected in rows:
                    if table=='source_links':actual=store.db.execute('SELECT * FROM source_links WHERE claim_id=? AND evidence_id=?',expected[:2]).fetchone()
                    else:actual=store.db.execute('SELECT * FROM '+table+' WHERE id=?',(expected[0],)).fetchone()
                    if not actual or tuple(actual)!=expected:raise SourceError('source_evidence_invalid')
        return {**value,'package_hash':key,'translation_text':derived[0]['text']}


def catalog_descriptor(store,key):
    value=library_package(store,key,approved=False,_catalog_integrity=True)
    return descriptor(value,key)


def evidence_rows(value,key,records):
    source='library:'+value['source_hash'];public=records[:1+len(value['spans']['reading'])]
    claim=key+':source-claim'
    return {'sources':[(source,value['source_hash'],value['source_filename'],'exercise','unknown')],
        'source_evidence':[(key+':'+s['id'],source,encoded(s['locator']),s['verbatim'],'prose','high','text_layer') for s in public],
        'source_claims':[(claim,'Enunciado e leitura revisados; verificação limitada ao pacote declarado.','single_source')],
        'source_links':[(claim,key+':'+s['id'],s['verbatim'],'unverified') for s in public]}


def approve_exercise(store,key,reviewed_hash,reviewer):
    if reviewed_hash!=key or reviewer!='local_owner':raise SourceError('review_binding_invalid')
    with store.transaction() as db:
        value=library_package(store,key,approved=False)
        previous=db.execute('SELECT manifest_hash FROM package_reviews WHERE package_hash=?',(key,)).fetchone()
        if previous:
            if previous[0]!=key:raise SourceError('review_binding_invalid')
            return
        records,_=_spans(store,value['spans'])
        for table,rows in evidence_rows(value,key,records).items():
            for row in rows:db.execute('INSERT OR IGNORE INTO '+table+' VALUES('+','.join('?' for _ in row)+')',row)
        db.execute('UPDATE source_derivations SET reviewer=? WHERE package_hash=?',(reviewer,key))
        db.execute('INSERT INTO package_reviews VALUES(?,?,?)',(key,key,reviewer))
        db.execute('INSERT INTO review_closures VALUES(?,0)',(key,))
        db.execute('UPDATE exercise_packages SET approved=1 WHERE hash=?',(key,))
        library_package(store,key)


def review_view(store,key):
    value=library_package(store,key,approved=False)
    statement=span_record(store,value['spans']['statement'])
    return {'package_hash':key,'original':statement['verbatim'],'translation':value['translation_text'],
        'translation_version':value['translation']['version'],'locator':statement['locator'],
        'readings':[{'original':span_record(store,s)['verbatim'],'locator':span_record(store,s)['locator']}
                    for s in value['spans']['reading']],
        'printed_page':value['printed_page'],'domain':value['domain_spec'],
        'warning':'A página original pode conter respostas. Abrir página ou resolução registra exposição antes da entrega.'}


def reading_view(store,key,request_id):
    value=library_package(store,key)
    from learning_os.ingestion.grounding import require_admin_reading
    require_admin_reading(store,key)
    from learning_os.ingestion.catalog import expose
    expose(store,key,'statement',request_id)
    records=[span_record(store,s) for s in [value['spans']['statement'],*value['spans']['reading']]]
    from learning_os.harness.grounding import public_view
    from learning_os.ingestion.grounding import deliver_reading
    ids=[key+':'+s['id'] for s in records]
    result={'package_hash':key,'source':{'label':value['source_filename']+' · fonte revisada única'},
        'evidence':[{'id':key+':'+s['id'],'verbatim':s['verbatim'],'locator':s['locator'],'confidence':'high'} for s in records],
        'translation':value['translation_text'],'translation_label':'Tradução revisada para português brasileiro; versão '+str(value['translation']['version']),
        'printed_page':value['printed_page'],'support_status':'single_source','synthesis':public_view(store,ids),
        'reviewed_comparisons':deliver_reading(store,key,request_id)}
    if value['schema']=='reviewed-derived-practice-v1':
        result.update(derived_statement=value['derivation']['statement'],
            translation_label='Tradução do exercício de referência; não é o novo enunciado gerado.',
            source={'label':value['source_filename']+' · referência original; o novo enunciado é prática gerada'})
    return result


def delivery_footprints(store,value,exposure_id,kind):
    if kind not in ('answer_page','worked_solution'):return
    if value.get('schema')=='reviewed-derived-practice-v1':
        raise SourceError('derived_private_content_unavailable')
    if value.get('schema')=='reviewed-exercise-v1':
        keys=[value['spans']['statement']] if kind=='answer_page' else value['spans']['solutions']
        records=[span_record(store,k) for k in keys]
        footprints=[(s['source_hash'],s['locator']['pdf_page'],0 if kind=='answer_page' else s['locator']['start'],
                     -1 if kind=='answer_page' else s['locator']['end']) for s in records]
    else:
        footprints=[(value['source_hash'],value['locator']['pdf_page'],0 if kind=='answer_page' else value['private_solution_span'][0],
                     -1 if kind=='answer_page' else value['private_solution_span'][1])]
    for record in footprints:store.db.execute('INSERT OR IGNORE INTO source_delivery_exposures VALUES(?,?,?,?,?)',(exposure_id,*record))


def private_view(store,key,kind,request_id):
    value=library_package(store,key,approved=False)
    if value['schema']=='reviewed-derived-practice-v1':raise SourceError('derived_private_content_unavailable')
    if kind not in ('answer_page','worked_solution') or (kind=='worked_solution' and not value['spans']['solutions']):
        raise SourceError('private_view_unavailable')
    from learning_os.ingestion.catalog import expose
    expose(store,key,kind,request_id) # exposure and delivery footprint commit first
    if kind=='worked_solution':return '\n'.join(span_record(store,k)['verbatim'] for k in value['spans']['solutions'])
    statement=span_record(store,value['spans']['statement'])
    return page_record(store,statement['page_record'])['image']


def challenge(value):
    """Concrete task identity; changing a label cannot erase prior assistance."""
    if value.get('schema') in SCHEMAS:
        pack=_pack(value['domain_spec'])
        if pack.domain_id=='integer_addition_v2':body={'family':'integer-addition','operands':sorted(pack.parameters)}
        elif pack.domain_id=='uniform_motion_v1':body={'family':'constant-speed-distance','parameters':pack.parameters}
        else:body={'family':'fixed-python-trace','parameters':pack.parameters}
    elif value.get('domain')=='integer_addition_v1':
        from learning_os.ingestion.pdf import PDF_SHA
        if value.get('source_hash')!=PDF_SHA or value.get('operands')!=[5,7,2]:return None
        body={'family':'integer-addition','operands':[2,5,7]}
    else:return None
    return identity(body)


def inherited_exposure_kinds(store,entry):
    """Conservative immutable answer history across pages, versions and aliases."""
    if entry['source_kind']=='regression_fixture':return set()
    active=store.db.execute('SELECT manifest_json FROM exercise_packages WHERE hash=?',(entry['package_hash'],)).fetchone()
    if not active:return set()
    value=strict_json(active[0]);signature=challenge(value);kinds=set()
    related=[value]
    for row in store.db.execute('SELECT hash,manifest_json FROM exercise_packages'):
        previous=strict_json(row['manifest_json'])
        if signature is not None and challenge(previous)==signature:
            kinds.update(r[0] for r in store.db.execute("SELECT DISTINCT kind FROM answer_exposures WHERE package_hash=? AND kind!='statement'",(row['hash'],)))
            related.append(previous)
    targets=[]
    for item in related:
        if item.get('schema')=='reviewed-derived-practice-v1':
            # A new rule-generated question is not printed on the reference
            # page. Keep explicit/alias exposure, never erase old PDF records.
            # Its parent answer/page history remains attached to the parent.
            continue
        if item.get('schema')=='reviewed-exercise-v1':
            ids=item['spans']['solutions'] or [item['spans']['statement']]
            ranges=[span_record(store,key) for key in ids]
            targets.extend((s['source_hash'],s['locator']['pdf_page'],s['locator']['start'],s['locator']['end']) for s in ranges)
        else:targets.append((item['source_hash'],item['locator']['pdf_page'],*item['private_solution_span']))
    for source,page,start,end in targets:
        if store.db.execute('SELECT 1 FROM source_access_log WHERE source_hash=? AND pdf_page=?',(source,page)).fetchone():
            kinds.add('answer_page')
        for row in store.db.execute('''SELECT e.kind,f.start,f.end FROM source_delivery_exposures f
            JOIN answer_exposures e ON e.id=f.exposure_id WHERE f.source_hash=? AND f.pdf_page IN (0,?)''',(source,page)):
            if row['end']==-1 or max(start,row['start'])<min(end,row['end']):kinds.add(row['kind'])
    return kinds
