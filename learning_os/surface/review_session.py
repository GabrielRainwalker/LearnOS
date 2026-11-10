"""Trusted review operations. All evidence authority stays in the harness."""
from learning_os.harness.contracts import ContractError,strict_json
from learning_os.harness.exercise_catalog import entries


KINDS=frozenset(('novel','retrieve','schedule'))


def enabled(session):
    return (getattr(session,'review_enabled',False) is True and session.complete
            and session.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]==5)


def projection(session):
    h=session.harness;sid=session.session_id;db=h._store.db;state=h.state(sid)
    public=h.review_state(sid)
    public.update(novel_candidates=[],can_retrieve=False,can_schedule=False,retrieval_schedule=None,
                  retrieval_requirement='Independent production and novel execution must precede a later study episode.')
    if not state['stopped']:return public
    if db.execute("SELECT 1 FROM evidence_intents WHERE target_session=? AND status='pending'",(sid,)).fetchone():return public
    for e in entries(h._store):
        if not e['source_authorized']:continue
        source=db.execute('SELECT session_id FROM catalog_bindings WHERE catalog_id=?',(e['catalog_id'],)).fetchone()
        if not source:continue
        try:h._novel_allowed(db,sid,source[0])
        except ContractError:continue
        if h.state(source[0])['phase']=='Input' and not h.state(source[0])['current_attempt']:
            public['novel_candidates'].append({'id':e['catalog_id'],'logical_id':e['logical_id'],'title':e['title']})
    try:
        role=h._retrieval_allowed(db,sid)
        if role=='later_retrieval':public['can_retrieve']=True
        elif public['status']=='due':
            public['can_retrieve']=True;public['retrieval_schedule']=public['schedules'][-1]['id']
    except ContractError:pass
    try:h._mastery_digest(db,sid)
    except ContractError:pass
    else:public['can_schedule']=public['status'] in ('choose_explicit_date','completed_choose_date')
    return public


def operate(session,identity,kind,raw):
    h=session.harness;sid=session.session_id
    if kind=='schedule':
        body=strict_json(raw)
        if type(body) is not dict or set(body)!={'due_at'}:raise ContractError('review_body_invalid')
        if not projection(session)['can_schedule']:raise ContractError('review_schedule_not_authorized')
        h.schedule_review(sid,identity,body['due_at'])
        return session._finish(identity,{'status':'scheduled'})
    if session.on_source_close is None:raise ContractError('browser_owner_unavailable')
    if kind=='novel':
        body=strict_json(raw)
        if type(body) is not dict or set(body)!={'exercise'} or type(body['exercise']) is not str:
            raise ContractError('review_body_invalid')
        candidate=next((e for e in projection(session)['novel_candidates'] if e['id']==body['exercise']),None)
        if not candidate:raise ContractError('novel_execution_not_authorized')
        source=h._store.db.execute('SELECT session_id FROM catalog_bindings WHERE catalog_id=?',(candidate['id'],)).fetchone()[0]
        token=h.assign_novel(sid,source,identity)
    else:
        if raw:raise ContractError('review_body_invalid')
        public=projection(session)
        if not public['can_retrieve']:raise ContractError('retrieval_not_authorized')
        token=h.prepare_retrieval(sid,identity,schedule_id=public['retrieval_schedule'])
    # Existing source revocation remains in effect. The supervisor additionally
    # destroys the complete owned browser context before beginning this attempt.
    session.on_source_close(identity,kind,token)
    return {'status':'closure_pending'}
