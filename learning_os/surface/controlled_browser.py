"""Attended supervisor capability, separate from the browser session secret."""
from learning_os.surface.catalog_session import CatalogDevelopmentPermit
from learning_os.surface.controlled_runtime import ControlledRuntime,_LivePermit


class ControlledCatalogPermit(CatalogDevelopmentPermit):
    def __init__(self,fingerprints,root,runtime):
        super().__init__(fingerprints,root)
        if type(runtime) is not ControlledRuntime:raise ValueError('controlled_runtime_required')
        if not runtime.store.offline:
            if type(runtime.permit) is not _LivePermit:raise ValueError('real_transport_disabled')
            runtime.permit.verify()
        self.runtime=runtime


def attend(session,read_confirmation=input,write=print):
    """Call locally after examining pending review; never registered with HTTP.

    Each invocation asks separately for the prospective exception and exact
    operation. Merely accepting Path B or viewing this screen dispatches nothing.
    """
    import json
    from learning_os.surface.m7_control import exception_confirmation,call_confirmation
    from learning_os.surface.controlled_session import execute_approved
    inner=session.session;runtime=inner.runtime
    if runtime.call is None:
        # Explicit attended resume only; GET/refresh/startup never reconstructs
        # or runs a generation. A changed frame/body cannot reuse the proposal.
        rows=runtime.store.db.execute("SELECT binding FROM m7_proposals WHERE status='proposed' ORDER BY rowid DESC").fetchall()
        bound=next((json.loads(r[0]) for r in rows if json.loads(r[0])['session_id']==inner.session_id),None)
        if bound is None:return False
        from learning_os.harness.diagnostic_scope import DiagnosticScope
        from learning_os.surface.projection import build_request
        runtime.scope=DiagnosticScope.issue(inner.harness,inner.session_id,bound['request_id'])
        row=inner.harness._store.db.execute('SELECT raw_json FROM submissions WHERE session_id=? ORDER BY rowid DESC LIMIT 1',(inner.session_id,)).fetchone()
        request=runtime.project_request(build_request(inner.harness,inner.session_id,learner_production=json.loads(row[0])['production']))
        runtime.prepare(inner.harness,inner.session_id,bound['request_id'],request)
    call=runtime.call
    proposal=call.exception_proposal(read_confirmation('Nome do revisor local: '))
    write(json.dumps(proposal,ensure_ascii=False,indent=2))
    phrase=exception_confirmation(proposal)
    if read_confirmation(phrase+'\n> ')!=phrase:return False
    call.approve_exception(proposal,phrase)
    review=call.review();write(json.dumps(review,ensure_ascii=False,indent=2))
    phrase=call_confirmation(review)
    if read_confirmation(phrase+'\n> ')!=phrase:return False
    call.approve(phrase)
    execute_approved(inner);return True
