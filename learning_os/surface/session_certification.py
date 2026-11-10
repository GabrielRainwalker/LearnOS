"""Fresh offline-only certification and one owned local session. No smoke path."""
import hashlib
import json
import msvcrt
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

from learning_os.harness.evidence import load_package
from learning_os.surface.certification import parser,assert_unchanged,CertificationError
from learning_os.surface.instruction_certification import historical_integrity,infrastructure_failure
from learning_os.surface.offline_stages import certify_stages
from learning_os.surface.projection import PROJECT
from learning_os.surface.server import LocalSurface,_OfflineSessionPermit

REPORT=PROJECT/'docs/setup/learning-os-session-results.json'
STAGES=PROJECT/'docs/setup/learning-os-session-stage-results'


def evidence_hashes():
    files=[PROJECT/'docs/setup/learning-os-instruction-selection-results.json',
           *sorted((PROJECT/'docs/setup/learning-os-offline-stage-results').glob('*.json')),
           PROJECT/'p_pdf_plan/ponder_test.txt']
    if len(files)!=56:raise RuntimeError('baseline_certification_evidence_missing')
    return {str(path.relative_to(PROJECT)):hashlib.sha256(path.read_bytes()).hexdigest() for path in files}


def validate_state_directory(path,hermes_source):
    folder=Path(path).resolve()
    forbidden={'profiles','.hermes','.learning-os-gate-b'}
    if any(part.lower() in forbidden for part in folder.parts):raise RuntimeError('protected_state_directory')
    roots=[Path(hermes_source).resolve().parent,*[PROJECT/p for p in
        ('compasso','learn','p_pdf_plan','docs','learning_os','tests','scripts','.git')]]
    if folder==PROJECT or any(folder.is_relative_to(root) for root in roots):
        raise RuntimeError('protected_state_directory')
    return folder


class StateLock:
    def __init__(self,folder):
        self.path=Path(folder)/'.session-owner.lock'
        self.file=None

    def __enter__(self):
        self.path.parent.mkdir(parents=True,exist_ok=True)
        self.file=self.path.open('a+b')
        try:
            self.file.seek(0,2)
            if self.file.tell()==0:self.file.write(b'0');self.file.flush()
            self.file.seek(0)
            msvcrt.locking(self.file.fileno(),msvcrt.LK_NBLCK,1)
        except BaseException:
            self.file.close();self.file=None
            raise RuntimeError('offline_session_already_running') from None
        return self

    def __exit__(self,*_):
        if self.file:
            try:self.file.seek(0);msvcrt.locking(self.file.fileno(),msvcrt.LK_UNLCK,1)
            finally:self.file.close();self.file=None


def certify_session(args):
    args.complete_session=True
    if args.enable_offline_surface:raise RuntimeError('legacy_activation_refused')
    if args.report and Path(args.report).resolve()!=REPORT:raise RuntimeError('diagnostic_path_refused')
    validate_state_directory(args.state_directory,args.hermes_source)
    baseline=evidence_hashes()
    report={'offline_only':True,'real_kimi_calls':0,'real_profile_access':False,'live_activation_permitted':False,
            'fourth_grant_permitted':False,'offline_session_permitted':False,'history_before':historical_integrity(),
            'baseline_evidence_before':baseline}
    STAGES.mkdir(exist_ok=True)
    def progress(value):
        report['complete_certification']=value
        REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    try:
        certified=certify_stages(args,STAGES,progress,complete=True)
        after=historical_integrity()
        if evidence_hashes()!=baseline:raise RuntimeError('baseline_evidence_changed')
        report.update(offline_passed=True,history_after=after,baseline_evidence_after=baseline,
                      model_input_isolation='passed',learner_output_isolation='passed',
                      source_server_revocation='passed',owned_browser_destruction='passed',
                      offline_session_permitted=True)
        permit=_OfflineSessionPermit(certified['final_fingerprints'])
    except CertificationError as error:
        report.update(offline_passed=False,failure=error.report)
        permit=None
    except Exception as error:
        report.update(offline_passed=False,failure=infrastructure_failure(error))
        permit=None
    try:
        report['history_after']=historical_integrity()
        if evidence_hashes()!=baseline:raise RuntimeError('baseline_evidence_changed')
    except Exception:
        report.update(offline_passed=False,offline_session_permitted=False,history_integrity_failed=True)
        permit=None
    REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return permit,report


def mock_responses(scenario):
    if scenario=='normal':return []
    if scenario=='provider-failure':return [(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
    if scenario=='invalid-id':
        def invalid(body):
            from learning_os.surface.offline_provider import KimiMock
            response=KimiMock.valid_response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':'invented','diagnosis':'sem_execucao'})
            return 200,response
        return [invalid]
    raise RuntimeError('mock_scenario_not_authorized')


def run_application(args,permit):
    if type(permit) is not _OfflineSessionPermit:raise RuntimeError('offline_session_activation_disabled')
    assert_unchanged(args,permit.fingerprints)
    folder=validate_state_directory(args.state_directory,args.hermes_source)
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.surface.session import SurfaceSession
    from learning_os.surface.browser_owner import SessionBrowserCoordinator
    with ExitStack() as lifetime:
        lifetime.enter_context(StateLock(folder))
        home=lifetime.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-session-peer-'))
        peer=lifetime.enter_context(KimiMock(home,responses=mock_responses(args.mock_scenario)))
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,
                                           peer.target,folder/'surface.sqlite3')
        lifetime.callback(runtime.close)
        runtime.verify=lambda:assert_unchanged(args,permit.fingerprints)
        session=SurfaceSession(folder/'learning-os.sqlite3',folder/'surface.sqlite3',runtime,complete=True)
        lifetime.callback(session.close)
        surface=LocalSurface(session,permit).start()
        lifetime.callback(surface.close)
        coordinator=SessionBrowserCoordinator(surface,args).start()
        lifetime.callback(coordinator.close)
        print('Learning_OS: janela offline dedicada aberta. Transporte HTTPS simulado local; nenhum provedor real.',flush=True)
        try:
            while surface.thread.is_alive():
                if coordinator.failures:raise RuntimeError('source_closure_failed_activation_stopped')
                if not coordinator.is_running():break
                time.sleep(.2)
        except KeyboardInterrupt:
            print('Learning_OS: encerrando processos e preservando o estado.',flush=True)


def main():
    cli=parser()
    cli.add_argument('--enable-offline-session',action='store_true')
    cli.add_argument('--mock-scenario',choices=['normal','invalid-id','provider-failure'],default='normal')
    args=cli.parse_args()
    args.report=args.report or REPORT
    permit,report=certify_session(args)
    print(json.dumps({'offline_passed':report.get('offline_passed',False),
        'python_tests':report.get('complete_certification',{}).get('python_tests'),
        'browser_renderer_checks':report.get('complete_certification',{}).get('browser_renderer_checks'),
        'live_activation_permitted':False,'report':str(REPORT)}),flush=True)
    if permit is None:return 1
    if args.enable_offline_session:run_application(args,permit)
    return 0


if __name__=='__main__':raise SystemExit(main())
