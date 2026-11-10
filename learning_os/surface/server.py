"""Minimal loopback renderer. No Hermes text or transcript route exists."""
import hashlib
import json
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class _AcceptancePermit:
    """Private in-process test permit; never a persisted activation certificate."""


class _CertifiedPermit:
    def __init__(self, fingerprints):
        self.fingerprints = fingerprints


class _OfflineSessionPermit(_CertifiedPermit):
    """Fresh, in-memory certificate for the owned-browser local-mock surface."""


class LocalSurface:
    def __init__(self, session, permit=None):
        from learning_os.surface.catalog_session import CatalogDevelopmentPermit,CatalogSession
        from learning_os.surface.controlled_browser import ControlledCatalogPermit
        from learning_os.app.permit import OfflineAppPermit
        from learning_os.surface.library_review import SourceIntake,LibraryReview
        from learning_os.surface.grounding_review import GroundingEditor,GroundingReview
        from learning_os.surface.derived_review import DerivedReview
        private_library=(type(session) in (SourceIntake,LibraryReview,GroundingEditor,GroundingReview,DerivedReview)
                         and type(permit) in (_AcceptancePermit,_OfflineSessionPermit))
        controlled=(type(session) is CatalogSession and type(permit) is ControlledCatalogPermit
                    and getattr(permit,'runtime',None) is getattr(session,'runtime',None))
        catalog_mode=(type(session) is CatalogSession and type(permit) in (CatalogDevelopmentPermit,ControlledCatalogPermit,OfflineAppPermit)
                      and getattr(session,'_catalog_permit',None) is permit)
        if type(permit) is OfflineAppPermit and permit.runtime is not getattr(session,'runtime',None):
            raise RuntimeError('offline_runtime_binding_required')
        store=getattr(getattr(session,'harness',None),'_store',None)
        if store and store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5) and not (catalog_mode or private_library):
            raise RuntimeError('catalog_surface_uncertified')
        if getattr(getattr(session, 'runtime', None), 'mode', None) == 'kimi_forwarding_smoke':
            raise RuntimeError('live_learner_activation_disabled')
        if catalog_mode:
            from learning_os.surface.live_transport import OwnedMockForwardingRuntime
            if type(session.runtime) is not OwnedMockForwardingRuntime and not controlled:
                raise RuntimeError('owned_mock_runtime_required')
        complete=getattr(session,'complete',False)
        if not catalog_mode and not isinstance(permit, (_AcceptancePermit, _CertifiedPermit)):
            raise RuntimeError("offline_surface_activation_disabled")
        if complete and not catalog_mode and type(permit) not in (_AcceptancePermit,_OfflineSessionPermit):
            raise RuntimeError('complete_session_activation_disabled')
        if complete and type(permit) is _OfflineSessionPermit:
            from learning_os.surface.live_transport import OwnedMockForwardingRuntime
            if type(session.runtime) is not OwnedMockForwardingRuntime:
                raise RuntimeError('owned_mock_runtime_required')
        if getattr(session.runtime, 'mode', None) == 'kimi_forwarding_mock' and not catalog_mode and type(permit) is not _AcceptancePermit and not (complete and type(permit) is _OfflineSessionPermit):
            raise RuntimeError('gate_a_surface_is_test_only')
        self.session = session
        self.catalog_mode=catalog_mode
        self.private_library=private_library
        self.complete=complete
        self.capability = secrets.token_hex(32)
        self.owner_token = secrets.token_hex(32)
        self.page = (Path(__file__).with_name("index.html")).read_bytes()
        if complete:
            self.page=self.page.replace(b'<html lang="pt-BR">',b'<html lang="pt-BR" data-mode="complete-offline">',1)
            self.page=self.page.replace(b'/* COMPLETE_SESSION_UI */',Path(__file__).with_name('session_ui.cjs').read_bytes(),1)
        if getattr(session,'review_mode',False):
            self.page=(Path(__file__).with_name('index.html')).read_bytes().replace(b'<html lang="pt-BR">',b'<html lang="pt-BR" data-mode="complete-offline">',1)
            script=('source_intake_ui.cjs' if type(session) is SourceIntake else
                    'derived_review_ui.cjs' if type(session) is DerivedReview else
                    'grounding_ui.cjs' if type(session) in (GroundingEditor,GroundingReview) else 'catalog_ui.cjs')
            self.page=self.page.replace(b'/* COMPLETE_SESSION_UI */',Path(__file__).with_name(script).read_bytes(),1)
        elif getattr(session,'package_hash',None):
            self.page=self.page.replace(b'Ponder',b'Kiselev').replace('Sua produção: fórmulas e conta'.encode(),'Sua produção: soma e resultado'.encode())
            start=self.page.index(b'<label for="dhkl_nm">')
            end=self.page.index(b'<button id="submit"',start)
            self.page=self.page[:start]+'<label for="total_matches">Total de fósforos</label><input id="total_matches" inputmode="numeric" autocomplete="off">\n'.encode()+self.page[end:]
        import base64
        def content_hash(tag):
            content = self.page.split(("<" + tag + ">").encode(), 1)[1].split(("</" + tag + ">").encode(), 1)[0]
            return base64.b64encode(hashlib.sha256(content).digest()).decode()
        self.csp = ("default-src 'none'; script-src 'sha256-" + content_hash("script") + "'; "
                    "style-src 'sha256-" + content_hash("style") + "'; connect-src 'self'; "
                    "base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'")
        if getattr(session,'review_mode',False): self.csp += '; img-src data:'
        if catalog_mode:self.render_catalog_page()
        surface = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def reply(self, status, body, html=False):
                data = body if html else json.dumps(body, ensure_ascii=False).encode()
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8" if html else "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Security-Policy", surface.csp)
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
                try:
                    self.end_headers()
                    self.wfile.write(data)
                except (ConnectionError,TimeoutError):
                    # Browser navigation/aborted fetch cannot undo a committed
                    # operation. Never attempt a second HTTP reply on this socket.
                    self.close_connection=True

            def admitted(self, *, api=False, post=False):
                # Also refuse a surface constructed before an explicit offline
                # migration. No old capability may activate the v4 database.
                store=getattr(getattr(surface.session,'harness',None),'_store',None)
                if store and store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5) and not (surface.catalog_mode or surface.private_library):
                    return False
                if surface.catalog_mode and not surface.session.admission_open:return False
                if getattr(surface.session,'review_mode',False) and surface.session.revoked: return False
                host = f"127.0.0.1:{surface.server.server_port}"
                origin = f"http://{host}"
                if self.headers.get("Host") != host:
                    return False
                supplied_origin = self.headers.get("Origin")
                if (post and supplied_origin != origin) or (supplied_origin and supplied_origin != origin):
                    return False
                if api and not secrets.compare_digest(self.headers.get("X-Learning-OS-Session", ""), surface.capability):
                    return False
                if api and surface.complete and not secrets.compare_digest(self.headers.get('X-Learning-OS-Owned-View',''),surface.owner_token):
                    return False
                return True

            def do_GET(self):
                if surface.private_library:
                    # Serialize *delivery* as well as snapshot construction
                    # against private source revocation/context destruction.
                    with surface.session.lock:
                        self.connection.settimeout(10)
                        return self.get_scoped()
                if surface.catalog_mode and self.path not in ('/','/api/session/operation','/api/catalog/navigation'):
                    # Serialize authorization + scoped read + delivery against
                    # switching. A queued stale GET cannot read the next item.
                    if not surface.session.lock.acquire(blocking=False):
                        return self.reply(503,{'error':'state_unavailable'})
                    try:return self.get_scoped()
                    finally:surface.session.lock.release()
                return self.get_scoped()

            def get_scoped(self):
                if not self.admitted(api=self.path.startswith("/api/")):
                    return self.reply(403, {"error": "request_denied"})
                if self.path == "/":
                    return self.reply(200, surface.page, html=True)
                if surface.catalog_mode and self.path=='/api/catalog':
                    try:return self.reply(200,surface.session.catalog())
                    except Exception:return self.reply(503,{'error':'catalog_unavailable'})
                if surface.catalog_mode and getattr(surface.session,'workspace_mode',False) and self.path=='/api/workspace':
                    try:return self.reply(200,surface.session.workspace())
                    except Exception:return self.reply(503,{'error':'workspace_unavailable'})
                if surface.catalog_mode and self.path=='/api/catalog/navigation':
                    try:return self.reply(200,surface.session.navigation_status(self.headers.get('X-Learning-OS-Request','')))
                    except Exception:return self.reply(400,{'error':'operation_unavailable'})
                if surface.complete and self.path=='/api/session/source':
                    if getattr(surface.session,'review_mode',False): return self.reply(404,{'error':'route_unavailable'})
                    # Revocation holds the same lock. No source response can
                    # remain queued for emission after revoke_source returns.
                    with surface.session.lock:
                        try:
                            if surface.catalog_mode and not surface.session.source_delivery_allowed():
                                return self.reply(403,{'error':'source_access_revoked'})
                            self.connection.settimeout(10)
                            value=surface.session.harness.source_view(surface.session.session_id)
                        except Exception:
                            return self.reply(403,{'error':'source_access_revoked'})
                        return self.reply(200,value)
                if surface.complete and not getattr(surface.session,'review_mode',False) and self.path=='/api/session/operation':
                    try:value=surface.session.operation_status(self.headers.get('X-Learning-OS-Request',''))
                    except Exception:return self.reply(400,{'error':'operation_unavailable'})
                    return self.reply(200,value)
                if surface.complete and self.path=='/api/session/progress':
                    try:return self.reply(200,surface.session.progress())
                    except Exception:return self.reply(503,{'error':'state_unavailable'})
                if self.path == "/api/session":
                    try:
                        return self.reply(200, surface.session.snapshot())
                    except Exception:
                        return self.reply(503, {"error": "state_unavailable"})
                self.reply(404, {"error": "route_unavailable"})

            def do_POST(self):
                if not self.admitted(api=True, post=True):
                    return self.reply(403, {"error": "request_denied"})
                routes = {"/api/attempt": "attempt", "/api/continue": "continue", "/api/stop": "stop"}
                if surface.complete:
                    routes.update({'/api/session/start':'start','/api/session/draft':'draft',
                                   '/api/session/finish':'finish','/api/stop':'finish'})
                if getattr(surface.session,'review_mode',False):
                    routes={'/api/catalog/'+kind:kind for kind in ('answer_page','worked_solution','approve')}
                    if type(surface.session) is SourceIntake:routes={'/api/catalog/prepare':'prepare'}
                    if type(surface.session) is GroundingEditor:routes={'/api/catalog/prepare':'prepare'}
                    if type(surface.session) is GroundingReview:routes={'/api/catalog/approve':'approve'}
                    if type(surface.session) is DerivedReview:routes={'/api/catalog/approve':'approve'}
                if surface.catalog_mode:routes.update({'/api/catalog/select':'select','/api/catalog/pause':'pause'})
                if surface.catalog_mode and getattr(surface.session.session,'review_enabled',False):
                    routes.update({'/api/session/'+kind:kind for kind in ('novel','retrieve','schedule')})
                if controlled:routes['/api/session/cancel-authorization']='cancel_authorization'
                if self.path not in routes:
                    return self.reply(404, {"error": "route_unavailable"})
                try:
                    if self.headers.get("Transfer-Encoding"):
                        raise ValueError("unsupported_body")
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 <= length <= 16000:
                        raise ValueError("unsupported_body")
                    self.connection.settimeout(10)
                    raw = self.rfile.read(length).decode("utf-8")
                    if len(raw.encode("utf-8")) != length:
                        raise ValueError("truncated_body")
                    # Drain bounded, authenticated input before refusing its
                    # semantics. Closing with unread TCP data can discard the
                    # HTTP refusal (WinError 10053) at the client. Never accept
                    # a caller-supplied closure proof or unbounded body.
                    if routes[self.path] not in {'attempt','draft','approve','select','prepare','novel','schedule'} and length:
                        raise ValueError('unsupported_body')
                    if getattr(surface.session,'review_mode',False):
                        # Linearize private delivery against approval/revocation.
                        # No answer-bearing response can be queued after revoke.
                        with surface.session.lock:
                            receipt=surface.session.operate(self.headers.get('X-Learning-OS-Request',''),routes[self.path],raw)
                            return self.reply(200,receipt)
                    if surface.catalog_mode:
                        # Recheck after bounded body delivery: an old request
                        # cannot bind itself to the newly selected exercise.
                        if not surface.session.lock.acquire(blocking=False):return self.reply(400,{'error':'operation_refused'})
                        try:
                            if not self.admitted(api=True,post=True):return self.reply(403,{'error':'request_denied'})
                            operation=surface.session.navigate if routes[self.path] in ('select','pause') else surface.session.operate
                            receipt=operation(self.headers.get('X-Learning-OS-Request',''),routes[self.path],raw)
                            return self.reply(200,receipt)
                        finally:surface.session.lock.release()
                    receipt = surface.session.operate(self.headers.get("X-Learning-OS-Request", ""), routes[self.path], raw)
                    return self.reply(200, receipt)
                except Exception:
                    return self.reply(400, {"error": "operation_refused"})

            def do_OPTIONS(self):
                self.reply(403, {"error": "request_denied"})
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        # Complete-session shutdown joins in-flight operations before SQLite
        # connections close. Legacy certification behavior stays unchanged.
        self.server.daemon_threads = not complete
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_port}/#{self.capability}"

    def rotate_capability(self):
        self.capability=secrets.token_hex(32)
        self.owner_token=secrets.token_hex(32)

    def render_catalog_page(self):
        """Fixed trusted templates; no source/learner/schema JSON embedded."""
        import base64
        page=Path(__file__).with_name('index.html').read_bytes()
        page=page.replace(b'<html lang="pt-BR">',b'<html lang="pt-BR" data-mode="complete-offline">',1)
        navigation=Path(__file__).with_name('exercise_catalog_ui.cjs').read_bytes()
        active=self.session.active_id is not None
        script=navigation+(b'\n'+Path(__file__).with_name('session_ui.cjs').read_bytes() if active else b'')
        if getattr(self.session,'workspace_mode',False):
            page=page.replace(b'data-mode="complete-offline"',b'data-mode="complete-offline" data-workspace="true"',1)
            script+=b'\n'+Path(__file__).with_name('workspace_ui.cjs').read_bytes()
        page=page.replace(b'/* COMPLETE_SESSION_UI */',script,1)
        page=page.replace(b'<h1>',b'<section id="catalog-panel"><h2>Exerc\xc3\xadcios</h2><div id="exercise-cards"></div><button id="pause-session">Pausar e voltar ao cat\xc3\xa1logo</button><p id="navigation-status" role="status"></p></section><dialog id="unsaved-dialog"><p>H\xc3\xa1 altera\xc3\xa7\xc3\xb5es n\xc3\xa3o salvas.</p><button id="switch-save">Salvar rascunho e trocar</button><button id="switch-discard">Descartar altera\xc3\xa7\xc3\xb5es locais</button><button id="switch-cancel">Cancelar</button></dialog><h1>',1)
        if not active:
            start=page.index(b'<h1>');end=page.index(b'<script>')
            page=page[:start]+'<h1>Learning_OS · catálogo offline de desenvolvimento</h1><p id="status"></p>\n'.encode()+page[end:]
        elif tuple(f.name for f in self.session.harness.domain_pack(self.session.active_id).input_fields)==('total_matches',):
            page=page.replace(b'Ponder',b'Kiselev').replace('Sua produção: fórmulas e conta'.encode(),'Sua produção: soma e resultado'.encode())
            start=page.index(b'<label for="dhkl_nm">');end=page.index(b'<button id="submit"',start)
            page=page[:start]+'<label for="total_matches">Total de fósforos</label><input id="total_matches" inputmode="numeric" autocomplete="off">\n'.encode()+page[end:]
        elif hasattr(self.session.harness.domain_pack(self.session.active_id),'public_parameters'):
            import html
            pack=self.session.harness.domain_pack(self.session.active_id)
            fields=[]
            for field in pack.input_fields:
                label={'total':'Total inteiro','distance_m':'Distância (m)','trace':'Valores após cada atualização, separados por vírgula'}[field.name]
                fields.append('<label for="'+html.escape(field.name,quote=True)+'">'+label+'</label><input id="'+
                    html.escape(field.name,quote=True)+'" inputmode="'+('text' if field.representation=='integer_sequence' else 'numeric')+'" autocomplete="off" disabled>')
            start=page.index(b'<label for="dhkl_nm">');end=page.index(b'<button id="submit"',start)
            page=page[:start]+('\n'.join(fields)+'\n').encode()+page[end:]
            page=page.replace(b'<p id="parameters"',b'<pre id="reference-code" hidden></pre><p id="parameters"',1)
            page=page.replace('Sua produção: fórmulas e conta'.encode(),
                ('Anotações da sua previsão (nenhum código será executado)' if pack.representation=='trusted_reference_trace' else 'Sua produção: igualdade e resultado').encode())
            page=page.replace(b'Ponder',b'atividade revisada')
        self.page=page
        def digest(tag):return base64.b64encode(hashlib.sha256(page.split(('<'+tag+'>').encode(),1)[1].split(('</'+tag+'>').encode(),1)[0]).digest()).decode()
        self.csp="default-src 'none'; script-src 'sha256-"+digest('script')+"'; style-src 'sha256-"+digest('style')+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"

    def start(self):
        self.thread.start()
        return self

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
