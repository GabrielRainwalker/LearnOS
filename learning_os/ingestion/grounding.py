"""Explicit human-reviewed annotations over approved public source spans.

Original text/packages never change. An annotation cannot authorize a model,
private solution, domain transition or mastery write. Cross-source reading is a
separate hash-bound approval, unavailable until its owned context is destroyed.
"""
from pathlib import Path

from learning_os.harness.evidence import encoded
from learning_os.harness.contracts import strict_json
from learning_os.harness.grounding import assess
from learning_os.ingestion.source_pages import (_require,SourceError,span_record,identity,sha,verify_document)
from learning_os.ingestion.library import library_package

_FIELDS={'root_package','normalized_text','requires_visual','links','lineage'}
_LINK={'package_hash','span_id','anchor','relation','modality'}


def require_admin_reading(store,package_hash):
    """Private administration cannot reopen sources of an active closed attempt.

    A process/profile lock alone is insufficient: a paused closed attempt lives
    across launches. Do not relabel source access as H1 or answer exposure.
    Refuse the delivery before bytes or a new annotation can be committed.
    """
    if closed_related_sessions(store,package_hash):raise SourceError('active_attempt_source_closed')


def closed_related_sessions(store,package_hash):
    """Source closure also constrains catalog navigation to related history."""
    from learning_os.ingestion.library import challenge
    row=store.db.execute('SELECT manifest_json FROM exercise_packages WHERE hash=?',(package_hash,)).fetchone()
    requested=strict_json(row[0]) if row else {}
    signature=challenge(requested)
    reference=requested.get('derivation',{}).get('parent_package')
    from learning_os.harness.reviews import active_source_records
    owners=set()
    for row in active_source_records(store):
        active=strict_json(row['manifest_json']);active_reference=active.get('derivation',{}).get('parent_package')
        related=(row['package_hash']==package_hash or (signature is not None and challenge(active)==signature)
            or active_reference==package_hash or row['package_hash']==reference
            or (reference is not None and active_reference==reference))
        if not related:continue
        if not row['stopped'] and (row['phase']!='Input' or row['source_revoked']):
            owners.add(row['owner_session'])
    return owners


def _compile(store,proposal):
    if (type(proposal) is not dict or set(proposal)!=_FIELDS
            or type(proposal['root_package']) is not str or type(proposal['normalized_text']) is not str
            or not proposal['normalized_text'].strip() or len(proposal['normalized_text'])>1000
            or type(proposal['requires_visual']) is not bool
            or type(proposal['links']) is not list or not 1<=len(proposal['links'])<=6
            or type(proposal['lineage']) is not list):raise SourceError('grounding_proposal_invalid')
    root=library_package(store,proposal['root_package'])
    from learning_os.ingestion.catalog import require_review_closed
    require_review_closed(store,proposal['root_package'])
    items=[];links=[];bindings=[];packages={};evidence=[]
    for link in proposal['links']:
        if type(link) is not dict or set(link)!=_LINK or any(type(link[k]) is not str for k in link):
            raise SourceError('grounding_link_invalid')
        value=library_package(store,link['package_hash']);require_review_closed(store,link['package_hash'])
        if any(value['domain_spec'][k]!=root['domain_spec'][k] for k in ('domain_id','version')):
            raise SourceError('grounding_domain_mismatch')
        if link['span_id'] not in [value['spans']['statement'],*value['spans']['reading']]:
            raise SourceError('grounding_private_span_refused')
        if not 1<=len(link['anchor'])<=1000 or link['modality'] not in ('prose','equation','table','example','caption'):
            raise SourceError('grounding_anchor_invalid')
        span=span_record(store,link['span_id']);key=link['package_hash']+':'+link['span_id']
        source='library:'+value['source_hash']
        item={'id':key,'source_id':source,'source_hash':value['source_hash'],'verbatim':span['verbatim'],
              'modality':link['modality'],'confidence':'high'}
        items.append(item);links.append({'evidence_id':key,'anchor':link['anchor'],'relation':link['relation'],'author':'human'})
        packages[link['package_hash']]=value
        bindings.append({'package_hash':link['package_hash'],'source_hash':value['source_hash'],
            'source_version':value['version'],'domain_hash':value['domain_hash'],'span_id':span['id'],
            'span_hash':span['span_hash'],'locator':span['locator']})
        evidence.append({'id':key,'package_hash':link['package_hash'],'source_sha256':value['source_hash'],
            'source_label':value['source_filename'],'original':span['verbatim'],'anchor':link['anchor'],
            'locator':span['locator'],'printed_page':value['printed_page'],
            'relation':link['relation'],'modality':link['modality']})
    if proposal['root_package'] not in packages:raise SourceError('grounding_root_link_required')
    lineage=[]
    for record in proposal['lineage']:
        if (type(record) is not dict or set(record)!={'sources','lineage','reason'}
                or type(record['sources']) is not list or len(record['sources'])!=2
                or any(type(s) is not str for s in record['sources'])):
            raise SourceError('grounding_lineage_invalid')
        lineage.append({**record,'sources':['library:'+s for s in record['sources']],'author':'human'})
    result=assess(proposal['normalized_text'],items,links,lineage,requires_visual=proposal['requires_visual'])
    manifest={'schema':'reviewed-grounding-v1','proposal':proposal,'scope':sorted(packages),
        'bindings':bindings,'verifier_sha256':sha((Path(__file__).parents[1]/'harness/grounding.py').read_bytes())}
    if len(encoded(manifest).encode())>16000:raise SourceError('grounding_manifest_size_limit')
    return manifest,{'normalized_text':proposal['normalized_text'],'assessment':result,'evidence':evidence,
        'scope':sorted(packages),'label':'Comparação de fontes revisada; não é verdade no mundo nem evidência de maestria.'}


def draft(store,proposal):
    with store.lock:
        _require(store);manifest,_=_compile(store,proposal);key=identity(manifest)
        for package in manifest['scope']:require_admin_reading(store,package)
        with store.transaction() as db:
            old=db.execute('SELECT manifest_json FROM grounding_drafts WHERE hash=?',(key,)).fetchone()
            if old and old[0]!=encoded(manifest):raise SourceError('grounding_manifest_conflict')
            if not old:db.execute('INSERT INTO grounding_drafts VALUES(?,?)',(key,encoded(manifest)))
        return key


def _load(store,key):
    row=store.db.execute('SELECT manifest_json FROM grounding_drafts WHERE hash=?',(key,)).fetchone()
    if not row:raise SourceError('grounding_draft_missing')
    manifest=strict_json(row[0])
    if type(manifest) is not dict or identity(manifest)!=key or 'proposal' not in manifest:
        raise SourceError('grounding_manifest_corrupted')
    expected,preview=_compile(store,manifest['proposal'])
    if manifest!=expected:raise SourceError('grounding_binding_changed')
    return manifest,preview


def review(store,key):
    with store.lock:
        _require(store);manifest,preview=_load(store,key)
        return {**preview,'hash':key,'proposal':manifest['proposal']}


def approve(store,key,reviewed_hash,reviewer):
    if reviewed_hash!=key or reviewer!='local_owner':raise SourceError('grounding_approval_mismatch')
    with store.lock:
        _require(store);manifest,_=_load(store,key)
        for package in manifest['scope']:require_admin_reading(store,package)
        with store.transaction() as db:
            previous=db.execute('SELECT * FROM grounding_approvals WHERE hash=?',(key,)).fetchone()
            if previous:
                if tuple(previous)!=(key,key,reviewer):raise SourceError('grounding_approval_corrupted')
                return
            # Bounded reading composition; no partial/truncated comparisons.
            for package in manifest['scope']:
                if len(reading(store,package))>=16:raise SourceError('grounding_reading_limit')
            db.execute('INSERT INTO grounding_approvals VALUES(?,?,?)',(key,key,reviewer))
            db.execute('INSERT INTO grounding_closures VALUES(?,0)',(key,))


def close_review(store,key,proof):
    from learning_os.harness.session_lifecycle import _ClosureProof
    if type(proof) is not _ClosureProof or proof.token!='review-to-reading':raise SourceError('grounding_context_closure_unverified')
    with store.lock:
        _require(store);_load(store,key)
        with store.transaction() as db:
            row=db.execute('SELECT reviewed_hash,reviewer FROM grounding_approvals WHERE hash=?',(key,)).fetchone()
            if not row or tuple(row)!=(key,'local_owner'):raise SourceError('grounding_not_approved')
            state=db.execute('SELECT verified FROM grounding_closures WHERE hash=?',(key,)).fetchone()
            if not state:raise SourceError('grounding_closure_missing')
            if state[0]!=1:db.execute('UPDATE grounding_closures SET verified=1 WHERE hash=?',(key,))


def reading(store,package_hash):
    with store.lock:
        _require(store);library_package(store,package_hash)
        result=[]
        for row in store.db.execute('''SELECT d.hash,d.manifest_json,a.reviewed_hash,a.reviewer,c.verified
            FROM grounding_drafts d JOIN grounding_approvals a ON a.hash=d.hash
            JOIN grounding_closures c ON c.hash=d.hash'''):
            value=strict_json(row['manifest_json'])
            if (identity(value)!=row['hash'] or row['reviewed_hash']!=row['hash'] or row['reviewer']!='local_owner'):
                raise SourceError('grounding_approval_corrupted')
            if row['verified']!=1 or package_hash not in value.get('scope',[]):continue
            _,preview=_load(store,row['hash']);result.append({'hash':row['hash'],**preview})
        if len(result)>16:raise SourceError('grounding_reading_limit')
        return result


def verify_bound(store,package_hash):
    for value in reading(store,package_hash):
        for source in {e['source_sha256'] for e in value['evidence']}:verify_document(store,source)


def deliver_review(store,key,request_id):
    from learning_os.ingestion.catalog import expose
    with store.lock:
        manifest,_=_load(store,key)
        for package in manifest['scope']:require_admin_reading(store,package)
        for package in manifest['scope']:expose(store,package,'statement','grounding:'+request_id+':'+package)
        return review(store,key)


def deliver_reading(store,package_hash,request_id):
    from learning_os.ingestion.catalog import expose
    with store.lock:
        values=reading(store,package_hash)
        for package in {p for v in values for p in v['scope']}:require_admin_reading(store,package)
        for package in {p for v in values for p in v['scope']}:
            expose(store,package,'statement','comparison:'+request_id+':'+package)
        return values


def candidates(store,root_package,request_id):
    """Private original-span selection. Never enumerate solutions or attempts."""
    from learning_os.ingestion.catalog import require_review_closed,expose
    with store.lock:
        _require(store);root=library_package(store,root_package);require_review_closed(store,root_package)
        require_admin_reading(store,root_package)
        packages=[]
        for row in store.db.execute('SELECT hash,manifest_json FROM exercise_packages WHERE approved=1 AND revoked=0 ORDER BY hash'):
            header=strict_json(row['manifest_json'])
            if header.get('schema')!='reviewed-exercise-v1':continue
            value=library_package(store,row['hash'])
            if any(value['domain_spec'][k]!=root['domain_spec'][k] for k in ('domain_id','version')):continue
            closure=store.db.execute('SELECT verified FROM review_closures WHERE package_hash=?',(row['hash'],)).fetchone()
            if closure and closure[0]==1:
                try:require_admin_reading(store,row['hash'])
                except SourceError:continue
                packages.append(value)
        if sum(1+len(v['spans']['reading']) for v in packages)>32:raise SourceError('grounding_candidate_limit')
        # Commit delivery scope for every included original before returning
        # any snapshot. No private-page/solution route exists in this editor.
        for value in packages:
            verify_document(store,value['source_hash'])
            expose(store,value['package_hash'],'statement','grounding-editor:'+request_id+':'+value['package_hash'])
        result=[]
        for value in packages:
            for key in [value['spans']['statement'],*value['spans']['reading']]:
                span=span_record(store,key)
                result.append({'package_hash':value['package_hash'],'span_id':key,'source_sha256':value['source_hash'],
                    'source_label':value['source_filename'],'locator':span['locator'],'original':span['verbatim'],
                    'kind':span['kind'],'logical_id':value['domain_spec']['logical_id']})
        return {'root_package':root_package,'candidates':result}
