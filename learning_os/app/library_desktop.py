"""Attended local PDF selection and source review, always outside study context."""
import secrets
import tempfile
from contextlib import ExitStack
from pathlib import Path

from learning_os.app.profiles import open_profile
from learning_os.app.release import ReleaseError
from learning_os.surface.session_certification import StateLock


def private_view(actor,authority):
    from learning_os.surface.server import LocalSurface,_OfflineSessionPermit
    from learning_os.surface.browser_owner import BrowserOwner
    from learning_os.surface.private_browser import PrivateOwnerJournal
    args=authority.args
    database=Path(actor.harness._store.db.execute('PRAGMA database_list').fetchone()[2])
    with ExitStack() as life:
        journal=PrivateOwnerJournal(actor,database.parent/'surface.sqlite3');life.callback(journal.close)
        surface=LocalSurface(actor,_OfflineSessionPermit(authority.fingerprints)).start();life.callback(surface.close)
        journal.opening()
        owner=BrowserOwner(args.browser_node,args.browser_node_modules,args.browser_executable,surface.url,surface.owner_token)
        life.callback(owner.dispose);journal.opened(owner)
        while not actor.done.wait(.2):
            if owner.child.poll() is not None:raise ReleaseError('private_review_cancelled')
        # Revocation and entire-context destruction are separate gates. Never
        # close_review or begin_library merely because a POST says approved.
        with actor.lock:actor.revoked=True
        proof=owner.close_verified('review-to-reading');journal.closed(owner)
        return proof


def add_material(parent,authority,folder):
    from tkinter import filedialog,simpledialog,messagebox
    from learning_os.ingestion.pdf import selected_identity
    from learning_os.ingestion.source_pages import extract_selected_page
    from learning_os.ingestion.catalog import close_review
    from learning_os.harness.policy import Harness
    from learning_os.surface.library_review import SourceIntake,LibraryReview
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.app.tasks import with_status
    folder=open_profile(folder)
    with ExitStack() as life:
        life.enter_context(StateLock(folder))
        harness=Harness(folder/'learning-os.sqlite3');life.callback(harness.close)
        if harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:
            messagebox.showinfo('Biblioteca indisponível neste perfil',
                'Este perfil usa o esquema anterior. Crie um perfil offline novo para a biblioteca. '
                'Nenhum dado foi migrado.',parent=parent);return False
        path=filedialog.askopenfilename(parent=parent,title='PDF local confiável — processamento sem rede',filetypes=[('PDF','*.pdf')])
        if not path:return False
        identity=selected_identity(path)
        page=simpledialog.askinteger('Página selecionada','Número da página no PDF (não a página impressa):',
            parent=parent,minvalue=1,maxvalue=256)
        if page is None:return False
        if not messagebox.askyesno('Confirmar importação local',
            'Processar SOMENTE esta página de um PDF local confiável?\n'
            'A página pode conter respostas; sua visualização registra exposição.\n'
            'Nenhuma execução de código, OCR, importação do livro inteiro ou aprovação automática.\n\n'
            f'Arquivo: {Path(path).name}\nPágina PDF: {page}\nSHA-256: {identity}',parent=parent):return False
        with_status(parent,authority.verify,'Verificando antes da importação')
        verified=with_status(parent,lambda:extract_selected_page(path,authority.args.poppler,identity,page),
            'Processando somente a página selecionada')
        home=life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-private-library-'))
        peer=life.enter_context(KimiMock(home));args=authority.args
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,folder/'surface.sqlite3')
        life.callback(runtime.close)
        intake=SourceIntake(folder/'learning-os.sqlite3',runtime,verified);life.callback(intake.close)
        private_view(intake,authority)
        key=intake.result
        if not key:raise ReleaseError('private_selection_incomplete')
        review=LibraryReview(folder/'learning-os.sqlite3',runtime,key);life.callback(review.close)
        proof=private_view(review,authority)
        close_review(harness._store,key,proof)
        # Exact repeated review resumes the existing identity, never creates
        # a duplicate item or clears prior assistance/exposure.
        old=harness._store.db.execute('SELECT session_id FROM session_packages WHERE package_hash=?',(key,)).fetchone()
        harness.begin_library(old[0] if old else 'library-'+secrets.token_hex(16),key)
        if peer.calls:raise ReleaseError('source_review_model_call_forbidden')
        return True


def review_relations(parent,authority,folder):
    """Only public metadata is shown natively; all originals stay in owned Edge."""
    import tkinter as tk
    from tkinter import messagebox
    from learning_os.harness.policy import Harness
    from learning_os.harness.exercise_catalog import entries
    from learning_os.ingestion import grounding
    from learning_os.surface.grounding_review import GroundingEditor,GroundingReview
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.app.tasks import with_status
    folder=open_profile(folder)
    with ExitStack() as life:
        life.enter_context(StateLock(folder));h=Harness(folder/'learning-os.sqlite3');life.callback(h.close)
        if h._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:
            messagebox.showinfo('Revisão indisponível','Este perfil não usa a biblioteca v5. Nenhum dado foi migrado.',parent=parent);return False
        available=[]
        from learning_os.ingestion.source_pages import SourceError
        for entry in entries(h._store):
            if entry['source_kind']!='reviewed_exercise' or not entry['source_authorized']:continue
            from learning_os.ingestion.library import library_package
            if library_package(h._store,entry['package_hash'])['schema']!='reviewed-exercise-v1':continue
            try:grounding.require_admin_reading(h._store,entry['package_hash'])
            except SourceError:continue
            available.append(entry)
        if not available:
            messagebox.showinfo('Nenhum material elegível',
                'Aprove primeiro um exercício da biblioteca local. Fontes de tentativas ativas fechadas '
                'permanecem indisponíveis: retome ou encerre a tentativa pela sessão.',parent=parent);return False
        window=tk.Toplevel(parent);window.title('Selecionar material para comparar');window.geometry('680x330')
        tk.Label(window,text='A comparação será vinculada à versão deste exercício. Somente materiais\naprovados do mesmo domínio aparecerão na revisão privada.').pack(pady=12)
        listing=tk.Listbox(window,exportselection=False,width=85,height=9);listing.pack(padx=16,pady=8)
        for e in available:listing.insert('end',e['title']+' · versão '+str(e['source_version']))
        selected=[]
        def choose():
            row=listing.curselection()
            if row:selected.append(available[row[0]]['package_hash']);window.destroy()
        tk.Button(window,text='Abrir seleção privada',command=choose).pack();parent.wait_window(window)
        if not selected:return False
        with_status(parent,authority.verify,'Verificando antes da revisão de fontes')
        home=life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-private-grounding-'))
        peer=life.enter_context(KimiMock(home));args=authority.args
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,folder/'surface.sqlite3');life.callback(runtime.close)
        editor=GroundingEditor(folder/'learning-os.sqlite3',runtime,selected[0]);life.callback(editor.close)
        private_view(editor,authority)
        if not editor.result:raise ReleaseError('grounding_selection_incomplete')
        review=GroundingReview(folder/'learning-os.sqlite3',runtime,editor.result);life.callback(review.close)
        proof=private_view(review,authority);grounding.close_review(h._store,editor.result,proof)
        if peer.calls:raise ReleaseError('grounding_review_model_call_forbidden')
        return True


def create_practice(parent,authority,folder):
    """Manual new parameters + separate owned source/question approval."""
    import re
    import tkinter as tk
    from tkinter import messagebox,simpledialog
    from learning_os.harness.policy import Harness
    from learning_os.harness.exercise_catalog import entries
    from learning_os.ingestion import library,derived_practice
    from learning_os.ingestion.catalog import close_review
    from learning_os.ingestion.grounding import require_admin_reading
    from learning_os.ingestion.source_pages import SourceError,require_page_admin
    from learning_os.surface.derived_review import DerivedReview
    from learning_os.surface.offline_provider import KimiMock
    from learning_os.surface.live_transport import OwnedMockForwardingRuntime
    from learning_os.app.tasks import with_status
    folder=open_profile(folder)
    with ExitStack() as life:
        life.enter_context(StateLock(folder));h=Harness(folder/'learning-os.sqlite3');life.callback(h.close)
        if h._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:
            messagebox.showinfo('Prática indisponível','Esta função exige um novo perfil v5. Nenhum dado foi migrado.',parent=parent);return False
        available=[]
        for entry in entries(h._store):
            if entry['source_kind']!='reviewed_exercise' or not entry['source_authorized']:continue
            value=library.library_package(h._store,entry['package_hash'])
            if value['schema']!='reviewed-exercise-v1':continue
            try:
                require_admin_reading(h._store,entry['package_hash'])
                for page in value['pages']:require_page_admin(h._store,value['source_hash'],page['reference']['pdf_page'])
            except SourceError:continue
            available.append((entry,value))
        if not available:
            messagebox.showinfo('Referência indisponível','Aprove um exercício original. Referências de tentativas fechadas ativas não podem ser reabertas.',parent=parent);return False
        window=tk.Toplevel(parent);window.title('Referência da prática nova');window.geometry('680x320')
        tk.Label(window,text='Escolha uma referência aprovada. O novo enunciado será gerado por regra,\nverificado pelo mesmo domínio e revisado separadamente; não será citação do PDF.').pack(pady=12)
        listing=tk.Listbox(window,width=85,height=9,exportselection=False);listing.pack(padx=16,pady=8)
        for entry,value in available:listing.insert('end',entry['title']+' · versão '+str(entry['source_version']))
        selected=[]
        def choose():
            row=listing.curselection()
            if row:selected.append(available[row[0]]);window.destroy()
        tk.Button(window,text='Escolher parâmetros novos',command=choose).pack();parent.wait_window(window)
        if not selected:return False
        entry,reference=selected[0]
        logical=simpledialog.askstring('Identidade nova','Nome único (letras minúsculas, números e hífen):',parent=parent)
        if logical is None:return False
        domain=reference['domain_spec']['domain_id']
        prompt={'integer_addition_v2':'Parcelas inteiras novas (2 a 6), separadas por vírgula:',
            'uniform_motion_v1':'Velocidade inteira (m/s), tempo inteiro (s):',
            'python_trace_v1':'Valor inicial, incrementos (1 a 4) do traçado fixo:'}[domain]
        raw=simpledialog.askstring('Parâmetros públicos novos',prompt,parent=parent)
        if raw is None:return False
        if len(raw)>120 or not re.fullmatch(r'\s*[0-9]{1,6}(?:\s*,\s*[0-9]{1,6}){1,5}\s*',raw):
            raise ReleaseError('derived_parameters_invalid')
        numbers=[int(n.strip()) for n in raw.split(',')]
        if domain=='integer_addition_v2':parameters={'operands':numbers}
        elif domain=='uniform_motion_v1':
            if len(numbers)!=2:raise ReleaseError('derived_parameters_invalid')
            parameters={'speed_m_s':numbers[0],'duration_s':numbers[1]}
        else:parameters={'start':numbers[0],'increments':numbers[1:]}
        retention=simpledialog.askstring('Meta de retenção',
            'Digite consultar, descartar ou fluente. Fluente exige todos os slots independentes; não há crédito por dica.',
            initialvalue='consultar',parent=parent)
        if retention is None:return False
        with_status(parent,authority.verify,'Verificando antes da prática derivada')
        key=derived_practice.draft(h._store,entry['package_hash'],logical,parameters,retention)
        home=life.enter_context(tempfile.TemporaryDirectory(prefix='learning-os-derived-review-'));peer=life.enter_context(KimiMock(home));args=authority.args
        runtime=OwnedMockForwardingRuntime(args.hermes_source,args.hermes_python,args.hermes_site_packages,peer.target,folder/'surface.sqlite3');life.callback(runtime.close)
        review=DerivedReview(folder/'learning-os.sqlite3',runtime,key);life.callback(review.close)
        proof=private_view(review,authority);close_review(h._store,key,proof)
        existing=h._store.db.execute('SELECT session_id FROM session_packages WHERE package_hash=?',(key,)).fetchone()
        h.begin_library(existing[0] if existing else 'practice-'+secrets.token_hex(16),key)
        if peer.calls:raise ReleaseError('derived_approval_model_call_forbidden')
        return True
