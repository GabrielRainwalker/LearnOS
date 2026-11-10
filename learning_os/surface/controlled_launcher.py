"""Fresh certification then optional attended isolated session. Default: no UI.

No real mode can be inferred from a report, environment flag or browser input.
The separately requested real mode additionally asks local transport enablement,
store initialization (if needed), exception approval and exact call approval.
"""
import json
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from learning_os.surface.certification import parser,fingerprints
from learning_os.surface.controlled_certification import certify
from learning_os.surface.controlled_runtime import ControlledRuntime,_LivePermit
from learning_os.surface.m7_accounting import Milestone7Accounting,DURABLE_ROOT
from learning_os.surface.m7_pricing import PricingPolicy
from learning_os.surface.controlled_browser import ControlledCatalogPermit,attend
from learning_os.surface.catalog_launcher import validate_development_root
from learning_os.surface.catalog_session import CatalogSession
from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
from learning_os.surface.server import LocalSurface
from learning_os.surface.session_certification import StateLock


def read_reviewed_pricing(path):
    """Public review JSON only; reject credential/profile paths before any I/O."""
    from learning_os.surface.m7_pricing import FinanceError
    path=Path(path)
    if (not path.is_absolute() or str(path).startswith('\\\\') or path.suffix.lower()!='.json'
            or path.name.lower() in ('auth.json','credentials.json')
            or any(p.lower() in ('.hermes','profiles','.aws','.learning-os-gate-b') for p in path.parts)):
        raise FinanceError('pricing_path_refused')
    if path.resolve()!=path or any(p.is_symlink() or p.is_junction() for p in (path,*path.parents)):
        raise FinanceError('pricing_path_refused')
    with path.open('r',encoding='utf-8') as stream:raw=stream.read(65537)
    if len(raw)>65536:raise FinanceError('pricing_incomplete')
    return PricingPolicy(json.loads(raw))


def isolated_state(root):
    from learning_os.harness.policy import Harness
    from learning_os.ingestion.storage import upgrade,upgrade_catalog
    root=validate_development_root(root);root.mkdir(exist_ok=True)
    marker=root/'.controlled-isolated.json'
    if not marker.exists():
        if any(p.name!='.session-owner.lock' for p in root.iterdir()):raise ValueError('unmarked_state_refused')
        marker.write_text(json.dumps({'kind':'controlled-ponder-isolated-v4','version':1}),encoding='utf-8')
    if json.loads(marker.read_text())!={'kind':'controlled-ponder-isolated-v4','version':1}:raise ValueError('isolated_marker_invalid')
    h=Harness(root/'learning-os.sqlite3')
    try:
        version=h._store.db.execute('SELECT version FROM metadata').fetchone()[0]
        if version!=4:
            h.begin_complete('p');upgrade(h._store);upgrade_catalog(h._store)
        if [r[0] for r in h._store.db.execute('SELECT session_id FROM catalog_bindings')]!=['p']:
            raise ValueError('isolated_ponder_only')
    finally:h.close()
    return root


def run_session(args,certificate,*,real=False,pricing_path=None,state=None):
    current=lambda:fingerprints(args)
    certificate.verify(current())
    with ExitStack() as life:
        permit=None
        if real:
            if pricing_path is None:raise ValueError('reviewed_pricing_required')
            pricing=read_reviewed_pricing(pricing_path)
            permit=_LivePermit.attended(certificate,current,pricing)
            if not DURABLE_ROOT.exists():
                phrase='CREATE M7 PROPOSAL STORE; NO REAL AUTHORIZATION'
                confirmation=input(phrase+'\n> ')
                store=Milestone7Accounting.initialize_durable(confirmation)
            else:store=Milestone7Accounting.open_durable()
            peer=None
        else:
            from learning_os.surface.controlled_demo import synthetic_history,synthetic_pricing,h1_response
            from learning_os.surface.offline_provider import KimiMock
            finance=Path(life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-7b-controlled-uat-')))
            history=synthetic_history(finance/'history',time.time());pricing=PricingPolicy(synthetic_pricing(time.time()))
            store=Milestone7Accounting._create_test(finance/'accounting',history,time.time)
            peer=life.enter_context(KimiMock(finance,smoke=True))
            peer.responses=[lambda body:h1_response(peer,body)]
        life.callback(store.close)
        runtime=ControlledRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,store,pricing,current,
            mock=peer.target if peer else None,permit=permit);life.callback(runtime.close)
        root=validate_development_root(state or Path(tempfile.mkdtemp(prefix='learning-os-m6c-controlled-')))
        life.enter_context(StateLock(root))
        isolated_state(root)
        browser_permit=ControlledCatalogPermit(certificate.fingerprints,root,runtime)
        session=CatalogSession(root/'learning-os.sqlite3',root/'surface.sqlite3',runtime,browser_permit);life.callback(session.close)
        surface=LocalSurface(session,browser_permit).start();life.callback(surface.close)
        owner=CatalogBrowserCoordinator(surface,args).start();life.callback(owner.close)
        print('Estado Ponder isolado: '+str(root),flush=True)
        print('MODO REAL REVISADO; nenhuma chamada sem duas aprovações individuais.' if real else 'MODO OFFLINE: credencial sintética e HTTPS local. Zero chamadas Kimi.',flush=True)
        seen=set()
        while owner.is_running():
            if owner.failures:raise RuntimeError('browser_closure_failed')
            if session.active_id:
                status=session.progress().get('authorization')
                if status and status['status']=='pending' and status['request_sha256'] not in seen:
                    seen.add(status['request_sha256'])
                    if input('Solicitação pendente. Digite REVISAR para abrir a revisão local; qualquer outra entrada mantém o envio bloqueado.\n> ')=='REVISAR':
                        try:attend(session)
                        except ValueError:print('Revisão bloqueada ou expirada. Nenhum envio automático; cancele a solicitação na interface.',flush=True)
            time.sleep(.2)


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    group=cli.add_mutually_exclusive_group();group.add_argument('--offline-session',action='store_true');group.add_argument('--reviewed-real-session',action='store_true')
    cli.add_argument('--reviewed-pricing',type=Path)
    a=cli.parse_args();state=a.state_directory;a.state_directory=None
    certificate,_=certify(a)
    if a.offline_session or a.reviewed_real_session:run_session(a,certificate,real=a.reviewed_real_session,pricing_path=a.reviewed_pricing,state=state)
    return 0


if __name__=='__main__':raise SystemExit(main())
