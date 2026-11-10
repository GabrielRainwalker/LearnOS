"""Trusted, separately approved new practice; never an invented source quote.

The domain supplies exact verification. This generator emits only the public
question/parameters, not an answer, worked solution, hint or mastery decision.
Its parent is a human-approved original-source package, never another generator.
"""
from pathlib import Path
from learning_os.harness.evidence import encoded
from learning_os.ingestion.source_pages import SourceError,identity,sha,_require

SCHEMA='reviewed-derived-practice-v1'


def statement(pack):
    p=pack.public_parameters()
    if pack.domain_id=='integer_addition_v2':
        operands=p['operands'];numbers=', '.join(map(str,operands[:-1]))+' e '+str(operands[-1])
        return 'Prática gerada por regra: some '+numbers+'. Registre as parcelas e o resultado em uma igualdade.'
    if pack.domain_id=='uniform_motion_v1':
        return f"Prática gerada por regra: um movimento mantém {p['speed_m_s']} m/s durante {p['duration_s']} s. Determine a distância em metros e registre a conta."
    return 'Prática gerada por regra: preveja total após cada atualização, sem executar código.\n'+p['reference_code']


def derivation(parent,pack):
    return {'kind':'deterministic_generated_practice','parent_package':parent['package_hash'],
        'source_claim_ids':[parent['package_hash']+':source-claim'],'statement':statement(pack),
        'hidden_cues':[],'generator_sha256':sha(Path(__file__).read_bytes())}


def validate(store,value,*,catalog_integrity=False):
    from learning_os.ingestion.library import library_package,_pack,challenge
    from learning_os.ingestion.catalog import require_review_closed
    d=value.get('derivation')
    if type(d) is not dict or type(d.get('parent_package')) is not str:raise SourceError('derived_binding_invalid')
    parent=library_package(store,d['parent_package'],_catalog_integrity=catalog_integrity)
    if parent['schema']!='reviewed-exercise-v1':raise SourceError('derived_original_parent_required')
    require_review_closed(store,parent['package_hash']);pack=_pack(value['domain_spec'])
    if any(value[k]!=parent[k] for k in ('source_hash','source_filename','spans','pages','printed_page','translation')):
        raise SourceError('derived_reference_changed')
    if any(value['domain_spec'][k]!=parent['domain_spec'][k] for k in ('domain_id','version')):
        raise SourceError('derived_domain_mismatch')
    if (value['domain_spec']['logical_id']==parent['domain_spec']['logical_id'] or challenge(value)==challenge(parent)):
        raise SourceError('derived_new_challenge_required')
    if d!=derivation(parent,pack):raise SourceError('derived_generator_binding_changed')
    return parent


def draft(store,parent_hash,logical_id,parameters,retention,*,version=1):
    from learning_os.ingestion.library import library_package,_pack,descriptor
    if type(version) is not int or version<1:raise SourceError('derived_version_invalid')
    with store.lock:
        _require(store);parent=library_package(store,parent_hash)
        if parent['schema']!='reviewed-exercise-v1':raise SourceError('derived_original_parent_required')
        spec={**parent['domain_spec'],'logical_id':logical_id,'parameters':parameters,'retention':retention}
        pack=_pack(spec)
        value={k:parent[k] for k in ('source_hash','source_filename','spans','pages','printed_page','translation')}
        value.update(schema=SCHEMA,version=version,domain_spec=spec,domain_hash=pack.contract_hash,
                     derivation=derivation(parent,pack))
        validate(store,value);key=identity(value)
        with store.transaction() as db:
            old=db.execute('SELECT hash FROM exercise_packages WHERE source_hash=? AND exercise_key=? AND version=?',
                           (value['source_hash'],logical_id,version)).fetchone()
            if old:
                if old[0]!=key:raise SourceError('derived_version_conflict')
                library_package(store,key,approved=False);return key
            db.execute('INSERT INTO exercise_packages VALUES(?,?,?,?,0,0,?)',
                       (key,value['source_hash'],version,encoded(value),logical_id))
            original_parent={'statement_span':parent['spans']['statement'],'translation_version':parent['translation']['version']}
            db.execute('INSERT INTO source_derivations(package_hash,kind,text,parent_json,reviewer) VALUES(?,?,?,?,?)',
                (key,'translation_pt_BR',parent['translation_text'],encoded(original_parent),'pending'))
            db.execute('INSERT INTO source_derivations(package_hash,kind,text,parent_json,reviewer) VALUES(?,?,?,?,?)',
                (key,'generated_practice_pt_BR',value['derivation']['statement'],encoded(value['derivation']),'pending'))
            from learning_os.harness.exercise_catalog import _insert_entries
            _insert_entries(db,[descriptor(value,key)])
        return key
