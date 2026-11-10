"""Trusted metadata for existing exercises only. No activation or state machine.

Catalog references are immutable pins, not substitutes for source approval.
All methods operate on the existing learner Store, never a provider journal.
"""
import hashlib
from dataclasses import asdict

from learning_os.domains.registry import get_pack
from learning_os.harness.contracts import ContractError, strict_json
from learning_os.harness.evidence import encoded, load_package, SOURCE_SHA, APPROVED
from learning_os.ingestion.pdf import PDF_SHA

PONDER = 'ponder-item-1'
KISELEV = 'kiselev-p25-addition'


def _digest(value):
    return hashlib.sha256(encoded(value).encode()).hexdigest()


def _ponder_identity(store):
    # v4 already pins the approved source. No worker filesystem access. The
    # supervisor still verifies the original before projection/source delivery.
    if store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
        return _digest(APPROVED)
    return load_package()['package_hash']


def _validate_persisted_ponder(db):
    """Same fixed evidence digest as the existing source-closed boundary.

    Scope queries to Ponder IDs: unrelated imported evidence is never composed
    into this validation or delivered as part of Ponder's source context.
    """
    evidence=[s['id'] for s in APPROVED['spans']]
    claims=[identity+'-claim' for identity in evidence]
    rows={
        'sources':[tuple(r) for r in db.execute("SELECT * FROM sources WHERE id='ponder-transcript'")],
        'source_evidence':[tuple(r) for identity in evidence for r in db.execute('SELECT * FROM source_evidence WHERE id=?',(identity,))],
        'source_claims':[tuple(r) for identity in claims for r in db.execute('SELECT * FROM source_claims WHERE id=?',(identity,))],
        'source_links':[tuple(r) for identity in claims for r in db.execute('SELECT * FROM source_links WHERE claim_id=?',(identity,))]}
    if _digest({table:sorted(values) for table,values in rows.items()})!='09eaf499637a2adcac566f9682a19456870f7eb88e2453893d9d8a400177613c':
        raise ContractError('catalog_session_source_mismatch')


def _descriptor(logical, package_hash, source_hash, version, domain, source_kind):
    pack = get_pack(domain, 1)
    target = pack.target()
    value = {'logical_id': logical, 'package_hash': package_hash, 'source_hash': source_hash,
             'source_version': version, 'domain_id': pack.domain_id, 'domain_version': pack.version,
             'domain_hash': pack.contract_hash, 'source_kind': source_kind,
             'target_id': target.target_id, 'item_id': target.item_id,
             'subject': 'Matemática' if logical == KISELEV else 'Física',
             'topic': 'Adição inteira' if logical == KISELEV else 'Cristalografia quantitativa',
             'title': 'Adição inteira · Kiselev' if logical == KISELEV else 'Ponder · regressão quantitativa',
             'activity_type': pack.activity_type}
    return {'catalog_id': _digest(value), **value}


def _legacy_specs(store):
    """Identify old records; unknown pending versions are retained, unavailable.

    Unknown approved content cannot acquire a trusted domain by migration.
    """
    from learning_os.ingestion.catalog import _validated_record
    result = [_descriptor(PONDER, _ponder_identity(store), SOURCE_SHA, 1,
                          'crystallography_v1', 'regression_fixture')]
    keys = {}
    for row in store.db.execute('SELECT * FROM exercise_packages ORDER BY hash'):
        value = strict_json(row['manifest_json'])
        if (not isinstance(value, dict) or _digest(value) != row['hash']
                or type(row['version']) is not int or row['version'] < 1
                or row['approved'] not in (0, 1) or row['revoked'] not in (0, 1)):
            raise ContractError('catalog_package_integrity_failed')
        if (store.db.execute('SELECT version FROM metadata').fetchone()[0]==5
                and value.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1')):
            from learning_os.ingestion.library import catalog_descriptor
            entry=catalog_descriptor(store,row['hash'])
            keys[row['hash']]=entry['logical_id'];result.append(entry)
            continue
        known = row['source_hash'] == PDF_SHA and value.get('domain') == 'integer_addition_v1'
        if not known:
            if row['approved']: raise ContractError('catalog_domain_not_supported')
            keys[row['hash']] = 'quarantine:' + row['hash']
            continue
        _validated_record(store, row, approved=bool(row['approved']))
        if (type(value.get('version')) is not int or value['version'] != row['version']
                or value.get('source_hash') != row['source_hash']):
            raise ContractError('catalog_source_version_mismatch')
        keys[row['hash']] = KISELEV
        result.append(_descriptor(KISELEV, row['hash'], PDF_SHA, row['version'],
                                  'integer_addition_v1', 'reviewed_pdf'))
    return result, keys


def _insert_entries(db, specs):
    for value in specs:
        db.execute('INSERT INTO exercise_catalog VALUES(?,?,?,?,?,?,?,?,?)',
                   (value['catalog_id'], value['logical_id'], value['package_hash'], value['source_hash'],
                    value['source_version'], value['domain_id'], value['domain_version'],
                    value['domain_hash'], encoded(value)))


def _entry(db, identity):
    row = db.execute('SELECT * FROM exercise_catalog WHERE id=?', (identity,)).fetchone()
    if not row: raise ContractError('catalog_entry_not_found')
    value = strict_json(row['descriptor_json'])
    if (not isinstance(value,dict) or value.get('catalog_id') != identity
            or _digest({k:v for k,v in value.items() if k != 'catalog_id'}) != identity):
        raise ContractError('catalog_entry_corrupted')
    if tuple(row)!=(identity,value['logical_id'],value['package_hash'],value['source_hash'],value['source_version'],
            value['domain_id'],value['domain_version'],value['domain_hash'],encoded(value)):
        raise ContractError('catalog_entry_corrupted')
    return value


def _validate_entry(store,value):
    """Fresh active-package verification; never a cached approval or descriptor."""
    if value['source_kind']=='reviewed_exercise':
        from learning_os.ingestion.library import catalog_descriptor
        expected=catalog_descriptor(store,value['package_hash'])
    elif value['logical_id']==PONDER:
        expected=_descriptor(PONDER,_ponder_identity(store),SOURCE_SHA,1,'crystallography_v1','regression_fixture')
    elif value['logical_id']==KISELEV:
        from learning_os.ingestion.catalog import _validated_record
        row=store.db.execute('SELECT * FROM exercise_packages WHERE hash=?',(value['package_hash'],)).fetchone()
        if not row:raise ContractError('catalog_source_not_authorized')
        _validated_record(store,row,approved=bool(row['approved']))
        expected=_descriptor(KISELEV,row['hash'],PDF_SHA,row['version'],'integer_addition_v1','reviewed_pdf')
    else:raise ContractError('catalog_domain_not_supported')
    if value!=expected:raise ContractError('catalog_snapshot_mismatch')


def pack_for_entry(entry):
    if entry['source_kind']=='reviewed_exercise':
        from learning_os.domains.extended_packs import build_pack
        pack=build_pack(entry['domain_spec'])
        if (pack.domain_id!=entry['domain_id'] or pack.version!=entry['domain_version']
                or pack.contract_hash!=entry['domain_hash']):raise ContractError('domain_binding_mismatch')
        return pack
    return get_pack(entry['domain_id'],entry['domain_version'])


def _authorized(store, entry):
    if entry['logical_id'] == PONDER:
        return _ponder_identity(store) == entry['package_hash']
    row = store.db.execute('SELECT approved,revoked,manifest_json FROM exercise_packages WHERE hash=?', (entry['package_hash'],)).fetchone()
    review = store.db.execute('SELECT manifest_hash FROM package_reviews WHERE package_hash=?', (entry['package_hash'],)).fetchone()
    closure = store.db.execute('SELECT verified FROM review_closures WHERE package_hash=?', (entry['package_hash'],)).fetchone()
    admitted=bool(row and row['approved'] == 1 and row['revoked'] == 0 and review
                and review[0] == entry['package_hash'] and closure and closure[0] == 1)
    if admitted and strict_json(row['manifest_json']).get('schema')=='reviewed-derived-practice-v1':
        parent=strict_json(row['manifest_json'])['derivation']['parent_package']
        source=store.db.execute('''SELECT p.approved,p.revoked,r.manifest_hash,c.verified FROM exercise_packages p
            JOIN package_reviews r ON r.package_hash=p.hash JOIN review_closures c ON c.package_hash=p.hash WHERE p.hash=?''',(parent,)).fetchone()
        admitted=bool(source and tuple(source)==(1,0,parent,1))
    return admitted


def _check_session(store, session, entry):
    db = store.db
    row = db.execute('SELECT * FROM exercises WHERE session_id=?', (session,)).fetchone()
    target = pack_for_entry(entry).target()
    if (not row or row['target_id'] != target.target_id or row['item_id'] != target.item_id
            or strict_json(row['target_json']) != strict_json(encoded(asdict(target)))):
        raise ContractError('catalog_session_target_mismatch')
    imported = db.execute('SELECT package_hash FROM session_packages WHERE session_id=?', (session,)).fetchone()
    details = db.execute('SELECT * FROM session_details WHERE session_id=?', (session,)).fetchone()
    if entry['logical_id'] == KISELEV or entry['source_kind']=='reviewed_exercise':
        review = db.execute('SELECT manifest_hash FROM package_reviews WHERE package_hash=?', (entry['package_hash'],)).fetchone()
        closure = db.execute('SELECT verified FROM review_closures WHERE package_hash=?', (entry['package_hash'],)).fetchone()
        package = db.execute('SELECT approved FROM exercise_packages WHERE hash=?', (entry['package_hash'],)).fetchone()
        if (not imported or imported[0] != entry['package_hash'] or not details
                or details['package_hash'] != entry['package_hash'] or not package or package[0] != 1
                or not review or review[0] != entry['package_hash'] or not closure or closure[0] != 1):
            raise ContractError('catalog_session_source_mismatch')
    elif imported or (details and details['package_hash'] != entry['package_hash']):
        raise ContractError('catalog_session_source_mismatch')
    elif details:
        # Existing complete Ponder sessions must retain their anchored evidence;
        # a legacy source-free session is not upgraded to invented reading proof.
        _validate_persisted_ponder(db)
    if row['current_attempt'] and not db.execute('SELECT 1 FROM attempts WHERE id=? AND session_id=?',
                                                (row['current_attempt'], session)).fetchone():
        raise ContractError('catalog_attempt_owner_mismatch')


def _insert_bindings(store, specs):
    for row in store.db.execute('SELECT * FROM exercises ORDER BY session_id'):
        imported = store.db.execute('SELECT package_hash FROM session_packages WHERE session_id=?', (row['session_id'],)).fetchone()
        matching = [e for e in specs if e['target_id'] == row['target_id'] and e['item_id'] == row['item_id']
                    and (not imported or e['package_hash'] == imported[0])]
        if len(matching) != 1: raise ContractError('catalog_session_not_supported')
        entry = matching[0]
        _check_session(store, row['session_id'], entry)
        store.db.execute('INSERT INTO catalog_bindings VALUES(?,?,?)',
                         (row['session_id'], entry['catalog_id'], entry['logical_id']))


def _require_v4(store):
    if store.db.execute('SELECT version FROM metadata').fetchone()[0] not in (4,5):
        raise RuntimeError('catalog_migration_required')


def validate_catalog(store):
    """Read-only consistency check; never creates or repairs missing bindings."""
    _require_v4(store)
    specs, keys = _legacy_specs(store)
    expected = {e['catalog_id']:e for e in specs}
    actual = [r[0] for r in store.db.execute('SELECT id FROM exercise_catalog')]
    if set(actual) != set(expected): raise ContractError('catalog_snapshot_mismatch')
    for identity in actual:
        if _entry(store.db, identity) != expected[identity]: raise ContractError('catalog_snapshot_mismatch')
        row = store.db.execute('SELECT * FROM exercise_catalog WHERE id=?', (identity,)).fetchone()
        e = expected[identity]
        if tuple(row) != (identity,e['logical_id'],e['package_hash'],e['source_hash'],e['source_version'],
                          e['domain_id'],e['domain_version'],e['domain_hash'],encoded(e)):
            raise ContractError('catalog_snapshot_mismatch')
    if any(row['exercise_key'] != keys[row['hash']] for row in store.db.execute('SELECT * FROM exercise_packages')):
        raise ContractError('catalog_exercise_key_mismatch')
    sessions = {r[0] for r in store.db.execute('SELECT session_id FROM exercises')}
    bindings = list(store.db.execute('SELECT * FROM catalog_bindings'))
    if {r['session_id'] for r in bindings} != sessions:
        raise ContractError('catalog_session_binding_missing')
    for row in bindings:
        entry = expected.get(row['catalog_id'])
        if not entry or row['logical_id'] != entry['logical_id']:
            raise ContractError('catalog_binding_mismatch')
        _check_session(store,row['session_id'],entry)


def entries(store):
    """Metadata only. No phase-6A caller can activate a learner surface."""
    with store.lock:
        validate_catalog(store)
        return [{**_entry(store.db,row[0]), 'source_authorized':_authorized(store,_entry(store.db,row[0])),
                 'activation_permitted':False} for row in store.db.execute('SELECT id FROM exercise_catalog ORDER BY logical_id,id')]


def binding(store, session_id):
    with store.lock:
        version=store.db.execute('SELECT version FROM metadata').fetchone()[0]
        if version==5:
            # Full graph audits remain mandatory at Store open, catalog reads
            # and trusted writes. A hot frame validates its own source/version,
            # target, review, schema and closure without reading other domains'
            # private pages repeatedly. No actual data/schema hash is cached.
            from learning_os.ingestion.v1_storage import validate_learning_schema
            validate_learning_schema(store.db)
        else:validate_catalog(store)
        row = store.db.execute('SELECT * FROM catalog_bindings WHERE session_id=?', (session_id,)).fetchone()
        if not row: raise ContractError('catalog_session_binding_missing')
        value = _entry(store.db,row['catalog_id'])
        if version==5:
            if value['logical_id']!=row['logical_id']:raise ContractError('catalog_binding_mismatch')
            _validate_entry(store,value);_check_session(store,session_id,value)
        if not _authorized(store,value): raise ContractError('catalog_source_not_authorized')
        return {'session_id':session_id, **value}


def bind_session(store, session_id, catalog_id):
    """Trusted metadata binding of an existing session; no attempt creation."""
    if not isinstance(session_id,str) or not isinstance(catalog_id,str):
        raise ContractError('catalog_binding_invalid')
    _require_v4(store)
    with store.transaction() as db:
        value = _entry(db,catalog_id)
        specs,_ = _legacy_specs(store)
        if value not in specs or not _authorized(store,value): raise ContractError('catalog_source_not_authorized')
        _check_session(store,session_id,value)
        old = db.execute('SELECT catalog_id FROM catalog_bindings WHERE session_id=?', (session_id,)).fetchone()
        if old:
            if old[0] != catalog_id: raise ContractError('catalog_binding_conflict')
            return
        db.execute('INSERT INTO catalog_bindings VALUES(?,?,?)',(session_id,catalog_id,value['logical_id']))


def exposure_kinds(store, logical_id):
    _require_v4(store)
    version=store.db.execute('SELECT version FROM metadata').fetchone()[0]
    if logical_id not in (PONDER,KISELEV) and version!=5:raise ContractError('catalog_exercise_not_supported')
    with store.lock:
        from learning_os.ingestion.storage import validate_catalog_schema
        validate_catalog_schema(store.db)
        result={row[0] for row in store.db.execute('''SELECT DISTINCT e.kind FROM answer_exposures e
            JOIN answer_exposure_scopes s ON s.exposure_id=e.id WHERE s.logical_id=?''',(logical_id,))}
        if version==5:
            from learning_os.ingestion.library import inherited_exposure_kinds
            selected=[_entry(store.db,row[0]) for row in store.db.execute('SELECT id FROM exercise_catalog WHERE logical_id=?',(logical_id,))]
            if not selected:raise ContractError('catalog_exercise_not_supported')
            for entry in selected:
                _validate_entry(store,entry)
                result.update(inherited_exposure_kinds(store,entry))
        return sorted(result)
