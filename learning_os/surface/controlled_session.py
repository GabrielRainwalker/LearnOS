"""Session hooks; no parallel pedagogical state machine or approval HTTP API."""
import json
from learning_os.harness.policy import PolicyError
from learning_os.harness.diagnostic_scope import DiagnosticScope
from learning_os.surface.controlled_runtime import ControlledRuntime


def enabled(session):
    return (type(session.runtime) is ControlledRuntime
            and session.harness.domain_pack(session.session_id).domain_id=='crystallography_v1')


def prepare(session,identity,production):
    runtime=session.runtime
    try:runtime.scope=DiagnosticScope.issue(session.harness,session.session_id,identity)
    except ValueError:return session._finish(identity,{'status':'unsupported'})
    from learning_os.surface.projection import build_request
    request=runtime.project_request(build_request(session.harness,session.session_id,learner_production=production))
    runtime.prepare(session.harness,session.session_id,identity,request)
    return session._finish(identity,{'status':'authorization_pending'})


def authorization(session):
    with session.runtime.financial_lock:
        store=session.runtime.store
        with store.lock:
            store._integrity();store.expire()
            rows=store.db.execute('SELECT * FROM m7_proposals ORDER BY rowid DESC').fetchall()
    row=next((r for r in rows if json.loads(r['binding'])['session_id']==session.session_id),None)
    if row is None:return None
    b=json.loads(row['binding'])
    if session.harness.accepted_instruction(session.session_id,b['request_id']):status='accepted'
    elif row['status'] in ('proposed','approved_offline'):status='pending'
    elif row['status'] in ('reserved_offline','consumed_offline'):status='running'
    elif row['status']=='cancelled':status='cancelled'
    elif row['status']=='expired':status='expired'
    else:status='withheld'
    return {'status':status,'request_sha256':b['wire_sha256'],'expires_at':b['expires_at'],
        'estimated_micro_usd':b['reserved_micro_usd'],'local_approval_required':status=='pending',
        'invoice_cap_guaranteed':False}


def reconcile_snapshot(public,authorization):
    # Worker commits may occur between independent read-only GET queries. Do
    # not stop polling on an accepted financial operation until this delivery
    # snapshot actually contains the committed H1 phase/assistance. Never invent
    # that phase client-side or emit an instruction from a financial record.
    if authorization and authorization['status']=='accepted' and public['hint_level']!='H1':
        return {**authorization,'status':'running','local_approval_required':False}
    return authorization


def guard(session,kind):
    state=authorization(session)
    if state and state['status'] in ('pending','running'):
        if state['status']=='running' or kind not in ('finish','cancel_authorization'):
            raise PolicyError('authorization_pending')
        cancel(session)


def cancel(session):
    runtime=session.runtime
    rows=runtime.store.db.execute("SELECT * FROM m7_proposals WHERE status IN ('proposed','approved_offline') ORDER BY rowid DESC").fetchall()
    for row in rows:
        if json.loads(row['binding'])['session_id']==session.session_id:runtime.store.cancel(row['ticket'])


def retry(session,identity):
    """Existing canonical retry requires no generation or financial authority."""
    state=session.harness.state(session.session_id)
    if state['phase']!='Intervene' or state['hint_level']!='H1':return None
    turn={'phase':'Intervene','action_kind':'retry','hint_level':'H1','source_visibility':'hidden',
        'diagnosis':'sem_execucao','instruction':session.harness.canonical(session.session_id,'retry')}
    decision=session.harness.propose(session.session_id,identity,turn)
    return session._finish(identity,{'status':decision.status,'instruction':decision.instruction})


def execute_approved(session):
    """Called by attended console only. GETs can reconcile while worker runs."""
    runtime=session.runtime;c=runtime.call
    if c is None or c.scope.session_id!=session.session_id:raise PolicyError('authorization_missing')
    try:runtime.execute_approved(session.database)
    except Exception:pass  # only persisted canonical instructions may be shown
    with session.lock:
        instruction=session.harness.accepted_instruction(session.session_id,c.scope.operation_id)
        receipt={'status':'accepted','instruction':instruction} if instruction else {'status':'withheld'}
        session._finish(c.scope.operation_id,receipt)
    return receipt
