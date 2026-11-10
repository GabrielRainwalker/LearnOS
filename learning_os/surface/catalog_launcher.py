"""Development-only temporary catalog. No real-state upgrade or provider path."""
import json
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path
from learning_os.surface.certification import parser,assert_unchanged
from learning_os.surface.catalog_session import CatalogDevelopmentPermit,CatalogSession
from learning_os.surface.session_certification import StateLock
from learning_os.surface.projection import PROJECT


def validate_development_root(root):
    return CatalogDevelopmentPermit({},root).root


def admit_state_root(folder):
    from learning_os.ingestion.pdf import PDF_SHA
    folder=validate_development_root(folder)
    marker=folder/'.catalog-development.json';expected={'kind':'learning-os-6c-disposable','source_sha256':PDF_SHA}
    if marker.exists():
        if json.loads(marker.read_text())!=expected:raise RuntimeError('development_state_marker_invalid')
    else:
        if (folder/'learning-os.sqlite3').exists() or (folder/'surface.sqlite3').exists():raise RuntimeError('existing_unmarked_state_refused')
        marker.write_text(json.dumps(expected),encoding='utf-8')


def prepare_state(args,folder,runtime,fingerprints):
    from learning_os.harness.policy import Harness
    from learning_os.ingestion import catalog
    from learning_os.ingestion.pdf import process,PDF_SHA
    from learning_os.ingestion.storage import upgrade_catalog
    from learning_os.surface.catalog_review import CatalogReview
    from learning_os.surface.server import LocalSurface,_OfflineSessionPermit
    from learning_os.surface.browser_owner import BrowserOwner
    admit_state_root(folder);database=folder/'learning-os.sqlite3'
    h=Harness(database)
    try:
        version=h._store.db.execute('SELECT version FROM metadata').fetchone()[0]
        if version==4:return
    finally:h.close()
    # Existing approved page/exercise only. Human review still owns approval.
    metadata,image=process(args.source_pdf,args.poppler)
    h=Harness(database)
    try:
        identity=catalog.import_document(h._store,metadata,image)
        try:catalog.package(h._store,identity);approved=True
        except ValueError:approved=False
    finally:h.close()
    if not approved:
        with ExitStack() as life:
            review=CatalogReview(database,runtime,identity);life.callback(review.close)
            surface=LocalSurface(review,_OfflineSessionPermit(fingerprints)).start();life.callback(surface.close)
            owner=BrowserOwner(args.browser_node,args.browser_node_modules,args.browser_executable,surface.url,surface.owner_token);life.callback(owner.dispose)
            print('Revisão privada do enunciado existente. Abrir resolução ou página original registra exposição.',flush=True)
            while not review.done.wait(.2):
                if owner.child.poll() is not None:raise RuntimeError('development_review_not_approved')
            proof=owner.close_verified('review-to-reading');catalog.close_review(review.harness._store,identity,proof)
    h=Harness(database)
    try:
        catalog.require_review_closed(h._store,identity)
        h.begin_complete('p');h.begin_imported('a',identity)
        upgrade_catalog(h._store) # explicit, isolated development root only
    finally:h.close()


def run_development(args,certificate):
    from learning_os.surface.catalog_certification import _FocusedCatalogCertificate
    if type(certificate) is not _FocusedCatalogCertificate:raise RuntimeError('fresh_catalog_certificate_required')
    fingerprints=certificate.fingerprints
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.surface.server import LocalSurface
    from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
    assert_unchanged(args,fingerprints)
    folder=validate_development_root(args.state_directory) if args.state_directory else Path(tempfile.mkdtemp(prefix='learning-os-m6c-'))
    folder.mkdir(parents=True,exist_ok=True)
    with ExitStack() as life:
        life.enter_context(StateLock(folder))
        admit_state_root(folder)
        home=life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-catalog-peer-'))
        peer=life.enter_context(KimiMock(home))
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,folder/'surface.sqlite3');life.callback(runtime.close)
        runtime.verify=lambda:assert_unchanged(args,fingerprints)
        prepare_state(args,folder,runtime,fingerprints)
        permit=CatalogDevelopmentPermit(fingerprints,folder)
        session=CatalogSession(folder/'learning-os.sqlite3',folder/'surface.sqlite3',runtime,permit);life.callback(session.close)
        surface=LocalSurface(session,permit).start();life.callback(surface.close)
        owner=CatalogBrowserCoordinator(surface,args).start();life.callback(owner.close)
        print('Catálogo 6C de desenvolvimento. Estado temporário: '+str(folder),flush=True)
        try:
            while owner.is_running():
                if owner.failures:raise RuntimeError('catalog_context_closure_failed')
                time.sleep(.2)
            if owner.failures:raise RuntimeError('catalog_context_closure_failed')
        except KeyboardInterrupt:print('Fechando janelas e preservando o estado temporário.',flush=True)
        except RuntimeError:
            if owner.failures:print('Troca bloqueada: fechamento do contexto não confirmado. Estado preservado; nenhuma tentativa independente foi iniciada.',flush=True)
            raise


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    cli.add_argument('--enable-development-catalog',action='store_true')
    args=cli.parse_args()
    if args.state_directory:validate_development_root(args.state_directory)
    from learning_os.surface.catalog_certification import certify
    certificate,report=certify(args)
    print(json.dumps({key:report[key] for key in ('focused_passed','python_tests','browser_renderer_checks',
        'completed_stages','temporary_development_permitted','v4_real_state_activation','live_activation_permitted')}),flush=True)
    if args.enable_development_catalog:run_development(args,certificate)
    return 0


if __name__=='__main__':raise SystemExit(main())
