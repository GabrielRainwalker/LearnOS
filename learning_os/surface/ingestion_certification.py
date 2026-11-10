"""Fresh aggregate certification and owned offline review/session, never Gate B."""
import hashlib
import json
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from learning_os.surface.projection import PROJECT
from learning_os.surface.certification import parser,assert_unchanged,CertificationError
from learning_os.surface.offline_stages import certify_stages
from learning_os.surface.session_certification import StateLock,validate_state_directory,evidence_hashes
from learning_os.surface.instruction_certification import historical_integrity,infrastructure_failure
from learning_os.surface.server import _OfflineSessionPermit,LocalSurface

REPORT=PROJECT/'docs/setup/learning-os-ingestion-results.json'
STAGES=PROJECT/'docs/setup/learning-os-ingestion-stage-results'


def baseline_hashes():
    paths=[PROJECT/'docs/setup/learning-os-session-results.json',PROJECT/'docs/setup/learning-os-session-files.json',
           *sorted((PROJECT/'docs/setup/learning-os-session-stage-results').glob('*.json'))]
    return {**evidence_hashes(),**{str(p.relative_to(PROJECT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths}}


def certify(args):
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    if args.enable_offline_surface: raise RuntimeError('legacy_activation_refused')
    if args.report and Path(args.report).resolve()!=REPORT:raise RuntimeError('diagnostic_path_refused')
    validate_state_directory(args.state_directory,args.hermes_source)
    folder=Path(args.state_directory).resolve()
    if folder.is_relative_to(PROJECT):
        # Reuse the existing M4 database, never a second learner store. The only
        # repository-local exception is its already ignored private state root.
        import subprocess
        if folder!=PROJECT/'.learning-os-offline-state' or subprocess.run(
                ['git','-C',str(PROJECT),'check-ignore','--quiet','--',str(folder/'learning-os.sqlite3')],
                capture_output=True).returncode:
            raise RuntimeError('private_source_state_must_be_ignored')
    before=baseline_hashes()
    report={'offline_only':True,'real_kimi_calls':0,'real_profile_access':False,'live_activation_permitted':False,
        'fourth_grant_permitted':False,'offline_session_permitted':False,'history_before':historical_integrity(),'baseline_before':before}
    STAGES.mkdir(exist_ok=True)
    permit=None
    def progress(value):
        report['complete_certification']=value
        REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    try:
        value=certify_stages(args,STAGES,progress,complete=True)
        if baseline_hashes()!=before:raise RuntimeError('baseline_evidence_changed')
        report.update(offline_passed=True,history_after=historical_integrity(),baseline_after=before,
            model_input_isolation='passed',learner_output_isolation='passed',source_server_revocation='passed',
            owned_browser_destruction='passed',offline_session_permitted=True)
        permit=_OfflineSessionPermit(value['final_fingerprints'])
    except CertificationError as error:report.update(offline_passed=False,failure=error.report)
    except Exception as error:report.update(offline_passed=False,failure=infrastructure_failure(error))
    try:
        report['history_after']=historical_integrity()
        if baseline_hashes()!=before:raise RuntimeError('baseline_evidence_changed')
    except Exception:
        permit=None;report.update(offline_passed=False,offline_session_permitted=False,history_integrity_failed=True)
    if permit is None:report['offline_session_permitted']=False
    REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return permit,report


def run_application(args,permit):
    if type(permit) is not _OfflineSessionPermit:raise RuntimeError('offline_session_activation_disabled')
    assert_unchanged(args,permit.fingerprints)
    from learning_os.ingestion.pdf import process
    from learning_os.ingestion.catalog import import_document,package,require_review_closed,close_review
    from learning_os.harness.policy import Harness
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.surface.catalog_review import CatalogReview
    from learning_os.surface.browser_owner import BrowserOwner,SessionBrowserCoordinator
    from learning_os.surface.session import SurfaceSession
    folder=validate_state_directory(args.state_directory,args.hermes_source)
    with ExitStack() as lifetime:
        lifetime.enter_context(StateLock(folder))
        metadata,image=process(args.source_pdf,args.poppler)
        h=Harness(folder/'learning-os.sqlite3')
        try: identity=import_document(h._store,metadata,image)
        finally:h.close()
        home=lifetime.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-ingestion-peer-'))
        peer=lifetime.enter_context(KimiMock(home))
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,folder/'surface.sqlite3')
        lifetime.callback(runtime.close)
        runtime.last_verification = {}
        runtime.verify=lambda:assert_unchanged(args,permit.fingerprints,timings=runtime.last_verification)
        h=Harness(folder/'learning-os.sqlite3')
        try:
            try:package(h._store,identity);approved=True
            except ValueError:approved=False
        finally:h.close()
        if not approved:
            with ExitStack() as review_lifetime:
                review=CatalogReview(folder/'learning-os.sqlite3',runtime,identity)
                review_lifetime.callback(review.close)
                surface=LocalSurface(review,permit).start();review_lifetime.callback(surface.close)
                owner=BrowserOwner(args.browser_node,args.browser_node_modules,args.browser_executable,surface.url,surface.owner_token)
                review_lifetime.callback(owner.dispose)
                print('Learning_OS: revisão local privada. Abrir a página original registra exposição à resposta.',flush=True)
                while not review.done.wait(.2):
                    if owner.child.poll() is not None:return
                # Server admission revoked first; destroy every review popup and
                # handle before constructing any learner surface/capability.
                proof=owner.close_verified('review-to-reading')
                close_review(review.harness._store,identity,proof)
        else:
            h=Harness(folder/'learning-os.sqlite3')
            try:require_review_closed(h._store,identity)
            finally:h.close()
        assert_unchanged(args,permit.fingerprints)
        session=SurfaceSession(folder/'learning-os.sqlite3',folder/'surface.sqlite3',runtime,complete=True,package_hash=identity)
        lifetime.callback(session.close)
        surface=LocalSurface(session,permit).start();lifetime.callback(surface.close)
        coordinator=SessionBrowserCoordinator(surface,args).start();lifetime.callback(coordinator.close)
        print('Learning_OS: prática offline de adição. Hermes com HTTPS simulado local; nenhum provedor real.',flush=True)
        try:
            while coordinator.is_running():
                if coordinator.failures:raise RuntimeError('source_closure_failed_activation_stopped')
                time.sleep(.2)
        except KeyboardInterrupt:print('Learning_OS: encerrando e preservando o estado.',flush=True)


def main():
    cli=parser()
    cli.add_argument('--source-pdf',type=Path,required=True)
    cli.add_argument('--poppler',type=Path,required=True)
    cli.add_argument('--enable-offline-session',action='store_true')
    args=cli.parse_args()
    args.report=args.report or REPORT
    permit,report=certify(args)
    print(json.dumps({'offline_passed':report.get('offline_passed',False),'offline_session_permitted':permit is not None,
        'python_tests':report.get('complete_certification',{}).get('python_tests'),
        'browser_checks':report.get('complete_certification',{}).get('browser_renderer_checks'),
        'live_activation_permitted':False,'report':str(REPORT)}),flush=True)
    if permit is None:return 1
    if args.enable_offline_session:run_application(args,permit)
    return 0


if __name__=='__main__':raise SystemExit(main())
