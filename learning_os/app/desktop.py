"""Ordinary offline Windows startup. No certification subprocess or live mode.

Only fresh app-owned profiles are created. Existing legacy learner state is
neither discovered, opened nor migrated. Errors displayed here are fixed codes.
"""
import json
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path

from learning_os.app.profiles import propose_profile, create_profile, open_profile
from learning_os.app.release import load_release, ReleaseError
from learning_os.surface.projection import PROJECT


def load_release_with_status(parent):
    from learning_os.app.tasks import with_status
    return with_status(parent,load_release)


def choose_profile(parent):
    import tkinter as tk
    from tkinter import simpledialog, messagebox
    base=PROJECT/'.learning-os-app-state'
    profiles=[]
    if base.exists():
        if base.is_symlink() or base.is_junction():raise ReleaseError('app_profile_root_refused')
        for folder in sorted(base.iterdir()):
            try:
                open_profile(folder)
                profiles.append((folder,json.loads((folder/'profile.json').read_bytes())['name']))
            except ValueError:
                # Preserve interrupted/incompatible evidence; do not repair it.
                continue
    window=tk.Toplevel(parent);window.title('Learning_OS · estudo offline')
    window.geometry('740x500');window.resizable(False,False)
    tk.Label(window,text='Retomar perfil ou criar um perfil offline separado.',wraplength=560).pack(pady=14)
    tk.Label(window,text='Tutor sintético local. Nenhuma chamada Kimi. Os dados antigos não serão migrados.').pack()
    listing=tk.Listbox(window,exportselection=False,height=8)
    for folder,name in profiles:listing.insert('end',name+' · '+folder.name[:8])
    listing.pack(fill='x',padx=24,pady=14)
    result=[]
    def resume():
        selection=listing.curselection()
        if selection:result.append(('resume',profiles[selection[0]][0],False));window.destroy()
    def library():
        selection=listing.curselection()
        if selection:result.append(('library',profiles[selection[0]][0],False));window.destroy()
    def grounding():
        selection=listing.curselection()
        if selection:result.append(('grounding',profiles[selection[0]][0],False));window.destroy()
    def practice():
        selection=listing.curselection()
        if selection:result.append(('practice',profiles[selection[0]][0],False));window.destroy()
    def fresh():
        name=simpledialog.askstring('Novo perfil','Nome do perfil offline:',parent=window)
        if name is None:return
        proposal=propose_profile(base,name)
        if not messagebox.askyesno('Criar perfil separado',
            'Criar um perfil NOVO, sem copiar nem migrar dados anteriores?\n\n'+proposal.name,parent=window):return
        review=messagebox.askyesno('Material de matemática',
            'Deseja revisar e aprovar o enunciado Kiselev neste perfil?\n'
            'A revisão privada registra qualquer exposição à resposta. '
            'Se escolher Não, o perfil começa apenas com Ponder (regressão).',parent=window)
        result.append(('new',proposal,review));window.destroy()
    controls=tk.Frame(window);controls.pack()
    tk.Button(controls,text='Retomar',command=resume).grid(row=0,column=0,padx=8,pady=5)
    tk.Button(controls,text='Criar novo perfil offline',command=fresh).grid(row=0,column=1,padx=8,pady=5)
    tk.Button(controls,text='Cancelar',command=window.destroy).grid(row=0,column=2,padx=8,pady=5)
    tk.Button(controls,text='Adicionar material local',command=library).grid(row=1,column=0,padx=8,pady=5)
    tk.Button(controls,text='Revisar relações entre fontes',command=grounding).grid(row=1,column=1,padx=8,pady=5)
    tk.Button(controls,text='Criar prática derivada',command=practice).grid(row=2,column=1,padx=8,pady=5)
    parent.wait_window(window)
    return result[0] if result else None


def review_arithmetic(harness,authority):
    """Reuse the existing private human-review page during new profile setup."""
    from learning_os.ingestion.pdf import process
    from learning_os.ingestion import catalog
    from learning_os.surface.catalog_review import CatalogReview
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.surface.server import LocalSurface,_OfflineSessionPermit
    from learning_os.surface.browser_owner import BrowserOwner
    args=authority.args;authority.verify()
    metadata,image=process(args.source_pdf,args.poppler)
    identity=catalog.import_document(harness._store,metadata,image)
    database=Path(harness._store.db.execute('PRAGMA database_list').fetchone()[2])
    with ExitStack() as life:
        home=life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-app-review-'))
        peer=life.enter_context(KimiMock(home))
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,database.parent/'surface.sqlite3')
        life.callback(runtime.close)
        review=CatalogReview(database,runtime,identity);life.callback(review.close)
        surface=LocalSurface(review,_OfflineSessionPermit(authority.fingerprints)).start();life.callback(surface.close)
        owner=BrowserOwner(args.browser_node,args.browser_node_modules,args.browser_executable,surface.url,surface.owner_token)
        life.callback(owner.dispose)
        while not review.done.wait(.2):
            if owner.child.poll() is not None:raise ReleaseError('source_review_not_approved')
        proof=owner.close_verified('review-to-reading')
        catalog.close_review(harness._store,identity,proof)
    harness.begin_imported('a',identity)


def run(authority,folder,*,parent=None):
    from learning_os.app.permit import OfflineAppPermit
    from learning_os.surface.session_certification import StateLock
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.surface.catalog_session import CatalogSession
    from learning_os.surface.catalog_browser import CatalogBrowserCoordinator
    from learning_os.surface.server import LocalSurface
    from learning_os.app.tasks import with_status
    if parent is None:authority.verify()
    else:with_status(parent,authority.verify,'Verificando antes de retomar o perfil')
    folder=open_profile(folder);args=authority.args
    with ExitStack() as life:
        life.enter_context(StateLock(folder))
        home=life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-app-peer-'))
        peer=life.enter_context(KimiMock(home))
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,folder/'surface.sqlite3')
        life.callback(runtime.close);runtime.verify=authority.verify
        permit=(OfflineAppPermit(authority,folder,runtime) if parent is None else
                with_status(parent,lambda:OfflineAppPermit(authority,folder,runtime),'Validando a admissão offline'))
        session=CatalogSession(folder/'learning-os.sqlite3',folder/'surface.sqlite3',runtime,permit);life.callback(session.close)
        surface=LocalSurface(session,permit).start();life.callback(surface.close)
        owner=CatalogBrowserCoordinator(surface,args).start();life.callback(owner.close)
        while owner.is_running():
            if owner.failures:raise ReleaseError('owned_browser_closure_failed')
            time.sleep(.2)
        if owner.failures:raise ReleaseError('owned_browser_closure_failed')


def main():
    import tkinter as tk
    from tkinter import messagebox
    parent=tk.Tk();parent.withdraw()
    try:
        authority=load_release_with_status(parent)
        while True:
            choice=choose_profile(parent)
            if choice is None:return 0
            kind,value,review=choice
            if kind=='library':
                from learning_os.app.library_desktop import add_material
                add_material(parent,authority,value)
                continue
            if kind=='grounding':
                from learning_os.app.library_desktop import review_relations
                review_relations(parent,authority,value)
                continue
            if kind=='practice':
                from learning_os.app.library_desktop import create_practice
                create_practice(parent,authority,value)
                continue
            if kind=='new':
                folder=create_profile(value,value.confirmation,schema_version=5,
                    prepare_sources=(lambda h:review_arithmetic(h,authority)) if review else None)
            else:folder=open_profile(value)
            break
        run(authority,folder,parent=parent)
        return 0
    except Exception as error:
        from learning_os.app.tasks import StartupCancelled
        if isinstance(error,StartupCancelled):return 0
        # Preserve useful frame locations without raw messages, learner data,
        # private model content, source text or credentials in desktop logs.
        from learning_os.surface.offline_stages import trace_frames
        folder=PROJECT/'.learning-os-release';folder.mkdir(exist_ok=True)
        if not folder.is_symlink() and not folder.is_junction():
            path=folder/('startup-failure-'+str(time.time_ns())+'.json')
            with path.open('x',encoding='utf-8') as stream:json.dump(trace_frames(error),stream,indent=2)
        messagebox.showerror('Learning_OS · abertura bloqueada',
            'A versão offline está ausente, alterada ou encontrou um bloqueio. '
            'Nenhuma chamada real foi autorizada. O estado existente foi preservado. '
            'Consulte o diagnóstico local; não repita envios.',parent=parent)
        return 1
    finally:parent.destroy()


if __name__=='__main__':raise SystemExit(main())
