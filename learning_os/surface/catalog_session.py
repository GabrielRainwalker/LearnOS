"""Development-only navigation journal; all pedagogy stays in the existing harness."""
import json
import secrets
import sqlite3
import tempfile
import threading
from pathlib import Path

from learning_os.harness.policy import Harness,PolicyError
from learning_os.harness.contracts import strict_json
from learning_os.harness.exercise_catalog import entries,binding
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.surface.session import SurfaceSession


class CatalogDevelopmentPermit:
    """Fresh in-memory focused-test authority, scoped to disposable local state."""
    def __init__(self,fingerprints,root,*,workspace=False):
        self.root=Path(root).resolve()
        if (not self.root.is_relative_to(Path(tempfile.gettempdir()).resolve())
                or not self.root.name.startswith('learning-os-m6c-')):
            raise ValueError('development_temporary_state_required')
        self.fingerprints=fingerprints
        if type(workspace) is not bool:raise ValueError('workspace_mode_invalid')
        self.workspace=workspace


class _BoundSession(SurfaceSession):
    def __init__(self,database,journal,runtime):
        self.database=Path(database);self.harness=Harness(database)
        self.complete=True;self.on_source_close=None;self.runtime=runtime
        self.last_timings={};self.journal_seconds=0.;self.lock=threading.RLock()
        self.journal_path=Path(journal).resolve();self.package_hash=None
        try:
            self.session_id=self.harness._store.db.execute('SELECT session_id FROM catalog_bindings ORDER BY session_id LIMIT 1').fetchone()[0]
            self._set_binding(self.session_id)
            self._open_journal(journal,True)
        except BaseException:self.harness.close();raise

    def _set_binding(self,sid):
        b=binding(self.harness._store,sid)
        self.session_id=sid
        self.package_hash=b['package_hash'] if b['source_kind'] in ('reviewed_pdf','reviewed_exercise') else None


class CatalogSession:
    complete=True
    catalog_mode=True

    def __init__(self,database,journal,runtime,permit):
        from learning_os.surface.controlled_browser import ControlledCatalogPermit
        from learning_os.app.permit import OfflineAppPermit
        if (type(permit) not in (CatalogDevelopmentPermit,ControlledCatalogPermit,OfflineAppPermit) or Path(database).resolve()!=permit.root/'learning-os.sqlite3'
                or Path(journal).resolve()!=permit.root/'surface.sqlite3'):
            raise ValueError('development_state_binding_required')
        if type(permit) is OfflineAppPermit and permit.runtime is not runtime:
            raise ValueError('offline_runtime_binding_required')
        self._catalog_permit=permit
        self.workspace_mode=getattr(permit,'workspace',False)
        if type(permit) is ControlledCatalogPermit:runtime.ordinary_journal=Path(journal).resolve()
        self.session=_BoundSession(database,journal,runtime)
        # New workspace only: a committed intervention already authorizes its
        # canonical retry. Legacy surfaces retain their certified runtime path.
        self.session.trusted_retry=self.workspace_mode
        self.harness=self.session.harness;self.runtime=runtime;self.lock=self.session.lock
        self.nav_lock=threading.RLock();self.on_source_close=None
        self.session.on_source_close=lambda *args:self.on_source_close(*args)
        self.admission_open=True;self.notice=None
        self.navigation=sqlite3.connect(journal,isolation_level=None,check_same_thread=False)
        self.navigation.row_factory=sqlite3.Row
        db=self.navigation
        try:
            db.execute('CREATE TABLE IF NOT EXISTS catalog_navigation(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active_id TEXT)')
            db.execute('INSERT OR IGNORE INTO catalog_navigation VALUES(1,NULL)')
            db.execute('''CREATE TABLE IF NOT EXISTS navigation_requests(id TEXT PRIMARY KEY,body_hash TEXT,
                target_id TEXT,token TEXT,status TEXT NOT NULL)''')
            db.execute('CREATE TABLE IF NOT EXISTS catalog_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),status TEXT NOT NULL,pids TEXT NOT NULL)')
            if self.workspace_mode:
                db.execute("CREATE TABLE IF NOT EXISTS workspace_entries(session_id TEXT PRIMARY KEY,mode TEXT NOT NULL CHECK(mode IN ('practice','reading')))")
                db.execute("CREATE TABLE IF NOT EXISTS workspace_entry_requests(id TEXT PRIMARY KEY REFERENCES navigation_requests(id),mode TEXT NOT NULL CHECK(mode IN ('practice','reading')))")
            previous=db.execute('SELECT status,pids FROM catalog_owner WHERE singleton=1').fetchone()
            if previous and previous['status']!='closed':
                from learning_os.surface.catalog_browser import verify_previous_owner
                verify_previous_owner(previous['status'],json.loads(previous['pids']))
                db.execute("UPDATE catalog_owner SET status='closed' WHERE singleton=1")
            self.session.review_enabled=(self.workspace_mode and
                self.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]==5)
            if self.session.review_enabled:self.harness.open_study_episode()
            if db.execute("SELECT 1 FROM navigation_requests WHERE status='pending'").fetchone():
                db.execute('BEGIN IMMEDIATE')
                db.execute("UPDATE navigation_requests SET status='interrupted',token=NULL WHERE status='pending'")
                db.execute('UPDATE catalog_navigation SET active_id=NULL WHERE singleton=1');db.commit()
                self.notice='navigation_interrupted'
            self.active_id=db.execute('SELECT active_id FROM catalog_navigation WHERE singleton=1').fetchone()[0]
            if self.active_id:self.session._set_binding(self.active_id);self.session._recover_requests(True)
        except BaseException:
            if db.in_transaction:db.rollback()
            self.navigation.close();self.session.close();raise

    @property
    def session_id(self):return self.active_id

    @property
    def package_hash(self):return self.session.package_hash if self.active_id else None

    def close(self):self.navigation.close();self.session.close()

    def _nonce(self):
        db=self.navigation
        row=db.execute("SELECT id FROM navigation_requests WHERE status='issued' ORDER BY rowid LIMIT 1").fetchone()
        if row:return row[0]
        identity=secrets.token_hex(24);db.execute("INSERT INTO navigation_requests(id,status) VALUES(?,'issued')",(identity,))
        return identity

    def catalog(self):
        with self.nav_lock,self.harness._store.lock:
            result=[];db=self.harness._store.db
            for entry in entries(self.harness._store):
                row=db.execute('SELECT session_id FROM catalog_bindings WHERE catalog_id=?',(entry['catalog_id'],)).fetchone()
                state=self.harness.state(row[0]) if row else None
                available=bool(entry['source_authorized'] and state)
                status='ended' if state and state['stopped'] else 'active' if row and row[0]==self.active_id else 'paused' if state and state['current_attempt'] else 'not_started'
                result.append({k:entry[k] for k in ('logical_id','subject','topic','title','source_version','domain_version','activity_type')}
                    | {'id':entry['catalog_id'],'source_type':entry['source_kind'],'available':available,'status':status,
                       'action':'unavailable' if not available else 'summary' if status=='ended' else 'resume' if state['current_attempt'] else 'start'})
                if self.workspace_mode:
                    mode=self.navigation.execute('SELECT mode FROM workspace_entries WHERE session_id=?',(row[0],)).fetchone() if row else None
                    result[-1]['entry_mode']=mode[0] if mode else None
            return {'exercises':result,'request_id':self._nonce(),'active':self.active_id is not None,'notice':self.notice}

    def navigation_status(self,identity):
        with self.nav_lock:
            row=self.navigation.execute('SELECT status FROM navigation_requests WHERE id=?',(identity,)).fetchone()
            if not row:raise PolicyError('unknown_request')
            return {'status':row[0]}

    def navigate(self,identity,kind,raw=''):
        if not self.lock.acquire(blocking=False):raise PolicyError('navigation_busy')
        try:
            from learning_os.surface import controlled_session
            if self.active_id and controlled_session.enabled(self.session):
                pending=controlled_session.authorization(self.session)
                if pending and pending['status'] in ('pending','running'):raise PolicyError('authorization_pending')
            with self.nav_lock:
                if kind not in ('select','pause') or not isinstance(raw,str):raise PolicyError('navigation_refused')
                value=strict_json(raw) if raw else {}
                fields={'exercise','entry'} if self.workspace_mode else {'exercise'}
                if kind=='select' and (not isinstance(value,dict) or set(value)!=fields or not isinstance(value['exercise'],str)):
                    raise PolicyError('navigation_refused')
                if kind=='select' and self.workspace_mode and value['entry'] not in ('reading','practice'):
                    raise PolicyError('navigation_refused')
                if kind=='pause' and raw:raise PolicyError('navigation_refused')
                import hashlib
                digest=hashlib.sha256((kind+'\0'+raw).encode()).hexdigest();db=self.navigation
                row=db.execute('SELECT * FROM navigation_requests WHERE id=?',(identity,)).fetchone()
                if not row or (row['body_hash'] and row['body_hash']!=digest):raise PolicyError('conflicting_navigation')
                if row['status']=='done':return {'status':'navigation_done'}
                if row['status']=='pending':return {'status':'navigation_pending'}
                if row['status']!='issued' or not self.admission_open:raise PolicyError('navigation_busy')
                if db.execute("SELECT 1 FROM requests WHERE status='pending'").fetchone():raise PolicyError('navigation_busy')
                target=None
                if kind=='select':
                    item=next((e for e in self.catalog()['exercises'] if e['id']==value['exercise'] and e['available']),None)
                    if not item:raise PolicyError('exercise_unavailable')
                    target=self.harness._store.db.execute('SELECT session_id FROM catalog_bindings WHERE catalog_id=?',(item['id'],)).fetchone()[0]
                    selected=binding(self.harness._store,target)
                    if self.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]==5 and selected['source_kind'] in ('reviewed_exercise','reviewed_pdf'):
                        from learning_os.ingestion.grounding import closed_related_sessions
                        for owner in closed_related_sessions(self.harness._store,selected['package_hash'])-{target}:
                            active=self.harness.state(owner)
                            if active['current_attempt'] and not active['stopped']:
                                raise PolicyError('related_attempt_source_closed')
                if self.on_source_close is None:raise PolicyError('browser_owner_unavailable')
                token=secrets.token_hex(24)
                db.execute('BEGIN IMMEDIATE')
                try:
                    db.execute("UPDATE navigation_requests SET body_hash=?,target_id=?,token=?,status='pending' WHERE id=?",(digest,target,token,identity))
                    if kind=='select' and self.workspace_mode:
                        db.execute('INSERT INTO workspace_entry_requests VALUES(?,?)',(identity,value['entry']))
                    db.commit()
                except BaseException:db.rollback();raise
                # Server admission is revoked before queued browser destruction.
                self.admission_open=False
                if self.active_id:
                    state=self.harness.state(self.active_id)
                    if state['phase']=='Input' and not state['stopped']:
                        self.harness.revoke_source(self.active_id,identity)
                self.on_source_close(identity,'navigate',token)
                return {'status':'navigation_pending'}
        finally:self.lock.release()

    def browser_closed(self,identity,kind,proof):
        with self.lock,self.nav_lock:
            if kind!='navigate':
                result=self.session.browser_closed(identity,kind,proof)
                self.owner_closed();return result
            db=self.navigation;row=db.execute('SELECT * FROM navigation_requests WHERE id=?',(identity,)).fetchone()
            if (not row or row['status']!='pending' or type(proof) is not _ClosureProof
                    or not secrets.compare_digest(proof.token,row['token'])):raise PolicyError('navigation_closure_unverified')
            if row['target_id']:binding(self.harness._store,row['target_id'])
            db.execute('BEGIN IMMEDIATE')
            try:
                db.execute('UPDATE catalog_navigation SET active_id=? WHERE singleton=1',(row['target_id'],))
                if self.workspace_mode and row['target_id']:
                    mode=db.execute('SELECT mode FROM workspace_entry_requests WHERE id=?',(identity,)).fetchone()
                    if not mode:raise PolicyError('navigation_entry_missing')
                    db.execute('INSERT OR REPLACE INTO workspace_entries VALUES(?,?)',(row['target_id'],mode[0]))
                db.execute("UPDATE navigation_requests SET status='done',token=NULL WHERE id=?",(identity,));db.commit()
            except BaseException:db.rollback();raise
            self.active_id=row['target_id'];self.notice=None
            self.owner_closed()
            if self.active_id:self.session._set_binding(self.active_id);self.session._recover_requests(True)

    def prepare_view(self):
        with self.lock,self.nav_lock:
            if self.active_id:
                self.session._set_binding(self.active_id)
                state=self.harness.state(self.active_id)
                if state['phase']=='Input' and not state['stopped']:self.harness.reopen_input(self.active_id)
            self.admission_open=True

    def progress(self):
        if not self.admission_open:raise PolicyError('navigation_busy')
        if not self.active_id:return {'catalog':True}
        public=self.session.progress()
        if self.workspace_mode:
            public['entry_mode']=self.entry_mode()
            if public['entry_mode']=='practice':public['source_available']=False
            public['workspace']=self.workspace()
        return public

    def entry_mode(self):
        if not self.workspace_mode or not self.active_id:return 'reading'
        with self.nav_lock:
            row=self.navigation.execute('SELECT mode FROM workspace_entries WHERE session_id=?',(self.active_id,)).fetchone()
            if not row:raise PolicyError('workspace_entry_missing')
            return row[0]

    def source_delivery_allowed(self):
        return self.admission_open and (not self.workspace_mode or self.entry_mode()=='reading')

    def workspace(self):
        if not self.workspace_mode or not self.admission_open:raise PolicyError('workspace_unavailable')
        from learning_os.app.workspace import workspace
        with self.lock:return workspace(self.harness)

    snapshot=progress

    def operate(self,*args):
        with self.lock:
            if not self.active_id or not self.admission_open:raise PolicyError('session_not_selected')
            if len(args)>1 and args[1] in ('novel','retrieve') and self.on_source_close is None:
                raise PolicyError('browser_owner_unavailable')
            return self.session.operate(*args)

    def operation_status(self,identity):
        if not self.active_id or not self.admission_open:raise PolicyError('session_not_selected')
        return self.session.operation_status(identity)

    def owner_opening(self):
        with self.nav_lock:self.navigation.execute("INSERT OR REPLACE INTO catalog_owner VALUES(1,'opening','[]')")

    def owner_opened(self,records):
        with self.nav_lock:self.navigation.execute("UPDATE catalog_owner SET status='open',pids=? WHERE singleton=1",(json.dumps(records),))

    def owner_closed(self):
        with self.nav_lock:self.navigation.execute("UPDATE catalog_owner SET status='closed',pids='[]' WHERE singleton=1")
