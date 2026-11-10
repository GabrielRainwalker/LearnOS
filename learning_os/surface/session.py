"""Trusted learner operations, stable identities, and small crash-recovery journal."""
import hashlib
import json
import os
import secrets
import sqlite3
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from learning_os.harness.contracts import ponder_target, LearnerSubmission
from learning_os.domains.ponder import public_parameters
from learning_os.harness.policy import Harness, PolicyError, canonical_instruction
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.projection import build_request, PROJECT
from learning_os.surface.latency import measure


def isolated_env(home):
    env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "COMSPEC", "PATH") if k in os.environ}
    env.update({"HERMES_HOME": str(home), "HOME": str(home), "USERPROFILE": str(home),
                "APPDATA": str(home), "LOCALAPPDATA": str(home), "TEMP": str(home), "TMP": str(home),
                "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1", "HERMES_ENABLE_PROJECT_PLUGINS": "0"})
    return env


class InstalledRuntime:
    def __init__(self, source, python, dependencies, *, response_script=None):
        self.source, self.python, self.dependencies = map(Path, (source, python, dependencies))
        self.calls = 0
        self.last_calls = []
        self.last_envelope = {}
        self.response_script = list(response_script or [])
        self.verify = None
        self.last_timings = {}

    def run(self, database, session_id, request_id, request):
        self.last_timings = {}
        self.last_gate_timings = {}
        with measure(self.last_timings, 'total_seconds'):
            try: return self._run(database, session_id, request_id, request)
            finally: self.last_timings.update({'gate_' + k:v for k,v in self.last_gate_timings.items()})

    def _run(self, database, session_id, request_id, request):
        if self.verify:
            with measure(self.last_timings, 'verification_seconds'): self.verify()
        with tempfile.TemporaryDirectory(prefix="learning-os-worker-") as scratch, self.gate(request, session_id, request_id) as gate:
            self.last_gate_timings = gate.timings
            payload = {"database": str(Path(database).resolve()), "session_id": session_id,
                       "request_id": request_id, "request": request, "gate_url": gate.url,
                       "gate_port": gate.server.server_port, "admission": gate.token, "home": scratch}
            payload.update(self.worker_options())
            with measure(self.last_timings, 'worker_process_seconds'):
                completed = self.invoke_worker([str(self.python), "-I", "-S", "-B", "-X", "utf8",
                                            str(PROJECT / "learning_os/surface/worker.py"), str(self.source),
                                            str(self.dependencies), str(PROJECT), scratch],
                                           input=json.dumps(payload), capture_output=True, text=True, encoding="utf-8",
                                           env=isolated_env(scratch), cwd=scratch, timeout=getattr(self, 'worker_timeout', 45))
            with measure(self.last_timings, 'envelope_validation_seconds'):
                self.calls += len(gate.calls)
                self.last_calls = gate.calls
                try:
                    envelope = json.loads(completed.stdout)
                except (ValueError, TypeError):
                    envelope = {}
                self.last_envelope = envelope
                if gate.failures:
                    from learning_os.surface.usage import ForwardingError
                    raise ForwardingError(gate.failures[0])
                if completed.returncode or envelope.get("guard_events") or gate.denials or "error" in envelope:
                    raise PolicyError("runtime_boundary_failed")
                return envelope.get("accepted") is True

    def invoke_worker(self, *args, **kwargs):
        return subprocess.run(*args, **kwargs)

    def worker_options(self):
        return {}

    def gate(self, request, session_id, request_id):
        responses = [self.response_script.pop(0)] if self.response_script else None
        return RequestGate(request, budget=1, responses=responses)


class SurfaceSession:
    def __init__(self, database, journal, runtime, *, complete=False, package_hash=None):
        self.last_timings = {}
        self.journal_seconds = 0.0
        self.complete = complete
        self.on_source_close = None
        self.database = Path(database)
        self.harness = Harness(self.database)
        if self.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
            self.harness.close()
            raise PolicyError('catalog_surface_uncertified')
        self.runtime = runtime
        self.lock = threading.RLock()
        self.package_hash=package_hash
        self.journal_path=Path(journal).resolve()
        selected_target=ponder_target()
        if package_hash:
            from learning_os.domains.arithmetic import target
            selected_target=target()
        with self.harness._store.lock:
            rows = self.harness._store.db.execute("SELECT session_id FROM exercises WHERE target_id=? AND item_id=?",
                                                (selected_target.target_id, selected_target.item_id)).fetchall()
        self.session_id = rows[0][0] if rows else ('learning-os-arithmetic' if package_hash else "learning-os-ponder")
        try:
            if package_hash:
                if not complete: raise PolicyError('complete_session_requires_owned_browser')
                self.harness.begin_imported(self.session_id,package_hash)
            elif complete:
                self.harness.begin_complete(self.session_id)
            else:
                self.harness.begin(ponder_target(), self.session_id)
                if self.harness._store.db.execute('SELECT 1 FROM session_details WHERE session_id=?',(self.session_id,)).fetchone():
                    raise PolicyError('complete_session_requires_owned_browser')
        except BaseException:
            self.harness.close()
            raise
        self._open_journal(journal,complete)

    def _open_journal(self,journal,complete):
        self.journal = sqlite3.connect(journal, isolation_level=None, check_same_thread=False)
        self.journal.row_factory = sqlite3.Row
        self._journal_execute("CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,kind TEXT,body_hash TEXT,status TEXT NOT NULL,receipt TEXT)")
        # Keep the legacy five-column table intact. A relational owner map
        # namespaces existing request identities without rewriting their rows.
        self._journal_execute('CREATE TABLE IF NOT EXISTS request_sessions(request_id TEXT PRIMARY KEY REFERENCES requests(id),session_id TEXT NOT NULL)')
        self._journal_execute('CREATE TABLE IF NOT EXISTS request_contexts(request_id TEXT PRIMARY KEY REFERENCES requests(id),role_id TEXT NOT NULL)')
        self._journal_execute('BEGIN IMMEDIATE')
        try:
            legacy=self.harness._store.db.execute('SELECT session_id FROM exercises WHERE target_id=? AND item_id=?',
                (ponder_target().target_id,ponder_target().item_id)).fetchone()
            legacy_id=legacy[0] if legacy else 'learning-os-ponder'
            self._journal_execute('INSERT OR IGNORE INTO request_sessions SELECT id,? FROM requests',(legacy_id,))
            self.journal.commit()
        except BaseException:
            self.journal.rollback();self.journal.close();self.harness.close();raise
        self._recover_requests(complete)

    def _recover_requests(self,complete):
        # Recover committed instructions without regeneration. Captured-but-unfinished
        # requests stay interrupted; a new explicit operation is required.
        for row in self._journal_execute("SELECT id,kind FROM requests WHERE status='pending' AND id IN (SELECT request_id FROM request_sessions WHERE session_id=?)",(self.session_id,)).fetchall():
            instruction = self.harness.accepted_instruction(self.session_id, row[0]) if self._request_current(row[0]) else None
            receipt={"status": "accepted", "instruction": instruction} if instruction else {"status": "interrupted"}
            if complete and not instruction:
                if row['kind']=='draft' and self.harness._store.db.execute('SELECT 1 FROM drafts WHERE session_id=? AND request_id=?',(self.session_id,row['id'])).fetchone():
                    receipt={'status':'saved'}
                elif row['kind']=='attempt':
                    captured=self.harness._store.db.execute('SELECT response_json FROM submissions WHERE session_id=? AND turn_id=?',(self.session_id,row['id'])).fetchone()
                    if captured and json.loads(captured[0])['status'] in ('incomplete','correct'):
                        receipt={'status':json.loads(captured[0])['status']}
                elif row['kind']=='schedule' and self.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]==5:
                    if self.harness._store.db.execute('SELECT 1 FROM review_schedules WHERE target_session=? AND id=?',(self.session_id,row['id'])).fetchone():
                        receipt={'status':'scheduled'}
            self._finish(row[0],receipt)

    def close(self):
        self.journal.close()
        self.harness.close()

    def _nonce(self):
        for row in self._journal_execute("SELECT id FROM requests WHERE status='issued' AND id IN (SELECT request_id FROM request_sessions WHERE session_id=?) ORDER BY rowid",(self.session_id,)).fetchall():
            if self._request_current(row[0]):return row[0]
        identity = secrets.token_hex(24)
        self._journal_execute('BEGIN IMMEDIATE')
        try:
            self._journal_execute("INSERT INTO requests(id,status) VALUES(?,'issued')", (identity,))
            self._journal_execute('INSERT INTO request_sessions VALUES(?,?)',(identity,self.session_id))
            context=self._review_context()
            if context:self._journal_execute('INSERT INTO request_contexts VALUES(?,?)',(identity,context))
            self.journal.commit()
        except BaseException:self.journal.rollback();raise
        return identity

    def _instructions(self):
        allowed = ({self.harness.canonical(self.session_id,'hint','H1')} if self.package_hash else
            {canonical_instruction("hint", h) for h in ("none", "H0", "H1", "H2", "H3", "H4")})
        allowed.update({canonical_instruction("retry"), canonical_instruction("stop")})
        if self.complete: allowed.add(self.harness.canonical(self.session_id,'attempt'))
        if self.complete and hasattr(self.harness.domain_pack(self.session_id),'public_parameters'):
            pack=self.harness.domain_pack(self.session_id)
            allowed={pack.canonical('hint',hint) for hint in pack.supported_hint_levels}
            allowed.update(pack.canonical(action) for action in ('attempt','retry','stop'))
        with self.harness._store.lock:
            floor=self._review_history_floor()
            rows = self.harness._store.db.execute("SELECT instruction FROM accepted_turns WHERE session_id=? AND rowid>=? ORDER BY rowid", (self.session_id,floor)).fetchall()
        if any(row[0] not in allowed for row in rows):
            raise PolicyError("persisted_output_not_admitted")
        return [row[0] for row in rows]

    def _review_history_floor(self):
        """A fresh evidence task cannot re-display another task's scaffolding."""
        if self.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:return 0
        state=self.harness.state(self.session_id);role=self.harness._attempt_role(state['current_attempt'])
        if not role or role['intent_id'] is None:return 0
        row=self.harness._store.db.execute('SELECT rowid FROM accepted_turns WHERE session_id=? AND turn_id=?',
            (self.session_id,role['intent_id'])).fetchone()
        if not row:raise PolicyError('review_history_boundary_missing')
        return row[0]

    def _review_context(self):
        if self.harness._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:return None
        role=self.harness._attempt_role(self.harness.state(self.session_id)['current_attempt'])
        return role['intent_id'] if role else None

    def _request_current(self,identity):
        context=self._review_context()
        if context is None or identity==context:return True
        row=self._journal_execute('SELECT role_id FROM request_contexts WHERE request_id=?',(identity,)).fetchone()
        return bool(row and row[0]==context)

    def _visible_work(self):
        attempts=self.harness.attempts(self.session_id)
        if not self._review_history_floor():return attempts
        # Preserve every original row. Only the active task and its explicit
        # retry ancestry may appear in the learner's closed production context.
        current=self.harness.state(self.session_id)['current_attempt'];visible=set()
        indexed={a['id']:a for a in attempts}
        while current:
            if current in visible or current not in indexed:raise PolicyError('review_history_boundary_invalid')
            visible.add(current);current=indexed[current]['parent_id']
        return [a for a in attempts if a['id'] in visible]

    def snapshot(self):
        with self.lock:
            state = self.harness.state(self.session_id)
            attempt = self.harness.attempt(state["current_attempt"]) if state["current_attempt"] else None
            public={"target": state["target"]["instruction"], "parameters": ({'domain':'integer_addition_v1','groups':[5,7,2],'unit':'fósforos'} if self.package_hash else public_parameters()), "phase": state["phase"],
                    "hint_level": state["hint_level"], "attempt_status": attempt["status"] if attempt else None,
                    "stopped": state["stopped"], "instructions": self._instructions(), "request_id": self._nonce()}
            pack=self.harness.domain_pack(self.session_id)
            if hasattr(pack,'public_parameters'):
                from dataclasses import asdict
                public['parameters']=pack.public_parameters()
                public['form']=[asdict(f) for f in pack.input_fields]
            return public

    def _finish(self, identity, receipt):
        self._admit_receipt(receipt)
        self._journal_execute("UPDATE requests SET status='done',receipt=? WHERE id=?", (json.dumps(receipt), identity))
        return receipt

    def _admit_receipt(self, receipt):
        if self.package_hash and isinstance(receipt,dict) and 'instruction' in receipt:
            allowed={self.harness.canonical(self.session_id,action,hint) for action,hint in
                [('hint','H1'),('attempt','none'),('stop','none'),('retry','none')]}
            if receipt['instruction'] not in allowed:raise PolicyError('receipt_not_admitted')
        if self.package_hash and isinstance(receipt,dict) and set(receipt)=={'status','instruction'} and receipt['status']=='accepted':
            if hasattr(self.harness.domain_pack(self.session_id),'public_parameters'):return
            if receipt['instruction'] in {self.harness.canonical(self.session_id,'hint','H1'),self.harness.canonical(self.session_id,'attempt')}:
                return
        if self.complete:
            if receipt in ({'status':'saved'},{'status':'closure_pending'},{'status':'unsupported'}): return
            from learning_os.surface import review_session
            if review_session.enabled(self) and receipt=={'status':'scheduled'}:return
            from learning_os.surface.controlled_session import enabled
            if enabled(self) and receipt in ({'status':'authorization_pending'},{'status':'authorization_cancelled'}):return
            if receipt=={'status':'accepted','instruction':canonical_instruction('attempt')}: return
        self._validate_receipt(receipt)

    def progress(self):
        if not self.complete: raise PolicyError('route_unavailable')
        with self.lock:
            public=self.snapshot()
            state=self.harness.state(self.session_id)
            public['summary']=self.harness.complete_summary(self.session_id)
            public['draft']=self.harness.draft(self.session_id)
            public['submitted_work']=[{k:a[k] for k in ('id','parent_id','kind','status','production','values','hint_level','diagnosis')}
                for a in self._visible_work() if a['production'] or a['values']]
            details=self.harness._details(self.harness._store.db,self.session_id)
            public['source_available']=state['phase']=='Input' and state['source_visibility']=='visible' and not details['source_revoked'] and not state['stopped']
            public['operations']=[]
            if not state['stopped']:
                public['operations'].append('finish')
                if public['source_available']: public['operations'].append('start')
                elif state['phase']=='ClosedAttempt': public['operations']+=['attempt','draft']
                elif self.harness.complete_choices(self.session_id)!=['stop']: public['operations'].append('continue')
            row=next((r for r in self._journal_execute("SELECT id,receipt FROM requests WHERE status='done' AND id IN (SELECT request_id FROM request_sessions WHERE session_id=?) ORDER BY rowid DESC",(self.session_id,)).fetchall()
                      if self._request_current(r['id'])),None)
            public['last_receipt']=json.loads(row['receipt']) if row else None
            if public['last_receipt']: self._admit_receipt(public['last_receipt'])
            from learning_os.surface import review_session
            if review_session.enabled(self):
                public['review']=review_session.projection(self)
                if public['review']['novel_candidates']:public['operations'].append('novel')
                if public['review']['can_retrieve']:public['operations'].append('retrieve')
                if public['review']['can_schedule']:public['operations'].append('schedule')
            from learning_os.surface import controlled_session
            if controlled_session.enabled(self):
                public['authorization']=controlled_session.reconcile_snapshot(public,controlled_session.authorization(self))
                if public['authorization'] and public['authorization']['status'] in ('pending','running'):
                    public['operations']=(['finish','cancel_authorization'] if public['authorization']['status']=='pending' else [])
            return public

    def operation_status(self, identity):
        """Read only the scoped delivery journal, without waiting for generation.

        A separate short-lived connection avoids sharing the writer connection
        or its long operation lock. This endpoint cannot create/replay work,
        expose receipts or authorize a phase; progress remains authoritative.
        """
        if not self.complete or not isinstance(identity,str) or len(identity)!=48 or any(c not in '0123456789abcdef' for c in identity):
            raise PolicyError('unknown_request')
        from contextlib import closing
        with closing(sqlite3.connect(self.journal_path.as_uri()+'?mode=ro',uri=True,timeout=.2)) as db:
            row=db.execute('SELECT status FROM requests WHERE id=? AND id IN '
                '(SELECT request_id FROM request_sessions WHERE session_id=?)',(identity,self.session_id)).fetchone()
        if not row or row[0] not in ('issued','pending','done'):raise PolicyError('unknown_request')
        return {'status':row[0]}

    def browser_closed(self, identity, kind, proof):
        """Supervisor only, after it revoked capabilities and verified Job exit."""
        with self.lock:
            row=self._journal_execute('SELECT status,kind FROM requests WHERE id=? AND id IN (SELECT request_id FROM request_sessions WHERE session_id=?)',(identity,self.session_id)).fetchone()
            if not self.complete or not row or row['status']!='pending' or row['kind']!=kind:
                raise PolicyError('source_closure_not_authorized')
            if kind=='start':
                self.harness.start_closed(self.session_id,identity,proof)
                return self._finish(identity,{'status':'accepted','instruction':self.harness.canonical(self.session_id,'attempt')})
            if kind=='finish':
                self.harness.finish_complete(self.session_id,identity,proof)
                return self._finish(identity,{'status':'accepted','instruction':canonical_instruction('stop')})
            from learning_os.surface import review_session
            if review_session.enabled(self) and kind in ('novel','retrieve'):
                begin=self.harness.begin_novel if kind=='novel' else self.harness.begin_retrieval
                begin(self.session_id,identity,proof)
                return self._finish(identity,{'status':'accepted','instruction':self.harness.canonical(self.session_id,'attempt')})
            raise PolicyError('source_closure_not_authorized')

    @staticmethod
    def _validate_receipt(receipt):
        allowed = {canonical_instruction("hint", h) for h in ("none", "H0", "H1", "H2", "H3", "H4")}
        allowed.update({canonical_instruction("retry"), canonical_instruction("stop")})
        if not isinstance(receipt, dict) or set(receipt) - {"status", "instruction", "reason"} or receipt.get("status") not in {"incomplete", "correct", "accepted", "withheld", "interrupted"}:
            raise PolicyError("receipt_not_admitted")
        if "instruction" in receipt and receipt["instruction"] not in allowed:
            raise PolicyError("receipt_not_admitted")
        if 'reason' in receipt:
            from learning_os.surface.usage import REASONS
            if receipt['status'] != 'withheld' or receipt['reason'] not in REASONS:
                raise PolicyError('receipt_not_admitted')

    def _journal_execute(self, *args, **kwargs):
        started = time.perf_counter()
        try: return self.journal.execute(*args, **kwargs)
        finally: self.journal_seconds += time.perf_counter() - started

    def operate(self, identity, kind, raw=""):
        started = time.perf_counter()
        with self.lock:
            self.last_timings = {'lock_wait_seconds':time.perf_counter() - started}
            journal_before = self.journal_seconds
            tx_before = self.harness._store.transaction_seconds
            commit_before = self.harness._store.commit_seconds
            try: return self._operate(identity, kind, raw)
            finally:
                self.last_timings.update(total_seconds=time.perf_counter() - started,
                    journal_sqlite_seconds=self.journal_seconds-journal_before,
                    harness_transaction_seconds=self.harness._store.transaction_seconds-tx_before,
                    harness_commit_seconds=self.harness._store.commit_seconds-commit_before)

    def _operate(self, identity, kind, raw=""):
        with self.lock:
            from learning_os.surface import controlled_session
            controlled=controlled_session.enabled(self)
            permitted=({'attempt','continue','start','draft','finish'} if self.complete else {'attempt','continue','stop'})
            from learning_os.surface import review_session
            if review_session.enabled(self):permitted=permitted|review_session.KINDS
            if controlled:permitted=permitted|{'cancel_authorization'}
            if kind not in permitted or not isinstance(raw, str) or len(raw) > 16000:
                raise PolicyError("invalid_surface_operation")
            if kind not in {"attempt", "draft", "novel", "schedule"} and raw:
                raise PolicyError("invalid_surface_operation")
            digest = hashlib.sha256((kind + "\0" + raw).encode()).hexdigest()
            row = self._journal_execute("SELECT * FROM requests WHERE id=? AND id IN (SELECT request_id FROM request_sessions WHERE session_id=?)", (identity,self.session_id)).fetchone()
            if row is None:
                raise PolicyError("unknown_request")
            if not self._request_current(identity):raise PolicyError('request_context_expired')
            if row["body_hash"] and row["body_hash"] != digest:
                raise PolicyError("conflicting_input_replay")
            if row["status"] == "done":
                receipt = json.loads(row["receipt"])
                self._admit_receipt(receipt)
                return receipt
            if row["status"] != "issued":
                raise PolicyError("request_in_progress")
            # Persist identity before any harness write or runtime invocation.
            self._journal_execute("UPDATE requests SET status='pending',kind=?,body_hash=? WHERE id=?", (kind, digest, identity))
            try:
                if review_session.enabled(self) and kind in review_session.KINDS:
                    return review_session.operate(self,identity,kind,raw)
                if controlled:
                    controlled_session.guard(self,kind)
                    if kind=='cancel_authorization':return self._finish(identity,{'status':'authorization_cancelled'})
                production = ""
                if self.complete and kind in ('attempt','continue','draft','start'):
                    with measure(self.last_timings, 'source_verification_seconds'): self.harness.verify_sources(self.session_id)
                if self.complete and kind in ('start','finish'):
                    if self.harness.state(self.session_id)['phase']=='Input' and not self.harness.state(self.session_id)['stopped']:
                        token=self.harness.revoke_source(self.session_id,identity)
                        if self.on_source_close is None: raise PolicyError('browser_owner_unavailable')
                        self.on_source_close(identity,kind,token)
                        return {'status':'closure_pending'}
                    if kind=='start': raise PolicyError('attempt_start_not_authorized')
                    self.harness.finish_complete(self.session_id,identity)
                    return self._finish(identity,{'status':'accepted','instruction':canonical_instruction('stop')})
                if self.complete and kind=='draft':
                    from learning_os.harness.contracts import strict_json
                    self.harness.save_draft(self.session_id,identity,strict_json(raw))
                    return self._finish(identity,{'status':'saved'})
                if kind == "attempt":
                    submission = LearnerSubmission.parse(raw,quantities=self.harness.quantities(self.session_id))
                    attempt = self.harness.submit(self.session_id, identity, raw)
                    if attempt["status"] != "incorrect":
                        return self._finish(identity, {"status": attempt["status"]})
                    production = submission.production
                elif kind == "stop":
                    state = self.harness.state(self.session_id)
                    decision = self.harness.propose(self.session_id, identity, {
                        "phase": state["phase"], "action_kind": "stop", "instruction": canonical_instruction("stop"),
                        "source_visibility": "hidden", "hint_level": state["hint_level"], "diagnosis": None})
                    return self._finish(identity, {"status": decision.status, "instruction": decision.instruction})
                else:
                    state = self.harness.state(self.session_id)
                    attempt = self.harness.attempt(state["current_attempt"]) if state["current_attempt"] else None
                    if state["stopped"] or state["phase"] not in {"Diagnose", "Intervene"} or not attempt or attempt["status"] != "incorrect":
                        raise PolicyError("continue_not_authorized")
                if self.complete and self.harness.complete_choices(self.session_id)==['stop']:
                    return self._finish(identity,{'status':'unsupported'})
                if controlled:
                    if kind=='continue':
                        result=controlled_session.retry(self,identity)
                        if result:return result
                    return controlled_session.prepare(self,identity,production)
                if kind=='continue' and getattr(self,'trusted_retry',False) and state['phase']=='Intervene':
                    if 'retry' not in self.harness.complete_choices(self.session_id):
                        raise PolicyError('continue_not_authorized')
                    # Trusted learner operation, not a model tool. Reuse the
                    # existing validator and transactional proposal path. Never
                    # manufacture a diagnosis or reduce inherited assistance.
                    decision=self.harness.propose(self.session_id,identity,{
                        'phase':state['phase'],'action_kind':'retry','hint_level':state['hint_level'],
                        'source_visibility':'hidden','diagnosis':attempt['diagnosis'],
                        'instruction':self.harness.canonical(self.session_id,'retry')})
                    return self._finish(identity,{'status':decision.status,'instruction':decision.instruction})
                error = None
                for _ in range(2):
                    with measure(self.last_timings, 'request_projection_seconds'):
                        request = build_request(self.harness, self.session_id, learner_production=production, error=error)
                    if hasattr(self.runtime, 'project_request'):
                        request = self.runtime.project_request(request)
                    self.runtime.run(self.database, self.session_id, identity, request)
                    instruction = self.harness.accepted_instruction(self.session_id, identity)
                    if instruction:
                        self._instructions()  # revalidate persisted output before disclosure
                        return self._finish(identity, {"status": "accepted", "instruction": instruction})
                    if self.harness.state(self.session_id)["stopped"]:
                        break
                    with self.harness._store.lock:
                        violation = self.harness._store.db.execute("SELECT last_code FROM violations WHERE session_id=? AND turn_id=?", (self.session_id, identity)).fetchone()
                    error = violation[0] if violation else "invalid_turn"
                return self._finish(identity, {"status": "withheld"})
            except Exception as error:
                # Never reflect raw exceptions, verifier records, model output or arguments.
                from learning_os.surface.usage import ForwardingError
                if isinstance(error, ForwardingError):
                    return self._finish(identity, {"status": "withheld", "reason": error.code})
                return self._finish(identity, {"status": "withheld"})
