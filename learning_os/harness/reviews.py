"""Evidence roles and explicit review dates in the existing harness/store.

No scores, generated dates, new mastery slots or model-owned operations. A
correct attempt fills at most one declared slot. Unrecorded historical study
episodes are never invented to establish later retrieval.
"""
import hashlib
import re
import secrets
from datetime import datetime,timezone

from learning_os.harness.evidence import encoded
from learning_os.harness.contracts import strict_json,ContractError


def now():return datetime.now(timezone.utc)


def date(value):
    if type(value) is not str or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|\+00:00)',value):
        raise ContractError('review_date_requires_explicit_utc')
    try:return datetime.fromisoformat(value.replace('Z','+00:00'))
    except ValueError:raise ContractError('review_date_invalid') from None


def active_source_records(store):
    """Keep a novel task's referenced source closed, including hinted retries.

    Attempts keep their goal/session owner. This explicit SQL projection adds
    the active task's source; it never grants access or substitutes history.
    """
    db=store.db
    base=list(db.execute('''SELECT e.session_id owner_session,e.phase,e.stopped,d.source_revoked,p.hash package_hash,p.source_hash,p.manifest_json
        FROM session_packages s JOIN exercises e ON e.session_id=s.session_id
        JOIN session_details d ON d.session_id=e.session_id JOIN exercise_packages p ON p.hash=s.package_hash
        WHERE e.stopped=0'''))
    extra=db.execute('''WITH RECURSIVE parents(owner,attempt,depth) AS (
        SELECT session_id,current_attempt,0 FROM exercises WHERE stopped=0 AND current_attempt IS NOT NULL
        UNION ALL SELECT x.owner,a.parent_id,x.depth+1 FROM parents x JOIN attempts a ON a.id=x.attempt
          WHERE a.parent_id IS NOT NULL AND x.depth<31)
        SELECT DISTINCT e.session_id owner_session,e.phase,e.stopped,d.source_revoked,p.hash package_hash,p.source_hash,p.manifest_json
        FROM parents x JOIN attempt_roles r ON r.attempt_id=x.attempt
        JOIN evidence_intents i ON i.id=r.intent_id JOIN session_packages s ON s.session_id=i.source_session
        JOIN exercise_packages p ON p.hash=s.package_hash JOIN exercises e ON e.session_id=x.owner
        JOIN session_details d ON d.session_id=e.session_id
        WHERE r.role='novel_execution' AND r.target_session=x.owner AND i.status='bound' ''')
    return [*base,*extra]


class Reviews:
    def _review_store(self):
        if self._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:
            raise ContractError('review_requires_v5')

    def _episode(self):
        self._review_store();key=getattr(self,'_study_episode',None)
        row=self._store.db.execute('SELECT started_at FROM study_episodes WHERE id=?',(key,)).fetchone()
        if not row:raise ContractError('trusted_study_episode_required')
        return key,row[0]

    def open_study_episode(self):
        """Owned supervisor only, once after previous browser owner verification."""
        self._review_store()
        if getattr(self,'_study_episode',None) is not None:return self._episode()[0]
        key=secrets.token_hex(24);stamp=now().isoformat()
        with self._store.transaction() as db:
            last=db.execute('SELECT max(started_at) FROM study_episodes').fetchone()[0]
            if last and date(stamp)<=date(last):raise ContractError('review_clock_not_forward')
            db.execute('INSERT INTO study_episodes VALUES(?,?)',(key,stamp))
            # A missing source-closure proof cannot be reconstructed on restart.
            db.execute("UPDATE evidence_intents SET status='abandoned' WHERE status='pending'")
        self._study_episode=key;return key

    def _role_binding(self,target,source,role):
        from learning_os.harness.exercise_catalog import binding
        a=binding(self._store,target);b=binding(self._store,source)
        if a['source_kind']!='reviewed_exercise' or b['source_kind']!='reviewed_exercise':
            raise ContractError('review_domain_not_supported')
        if (a['domain_id'],a['domain_version'])!=(b['domain_id'],b['domain_version']):
            raise ContractError('review_cross_domain_refused')
        return {'target_binding':a['catalog_id'],'source_binding':b['catalog_id'],'source_session':source,'role':role}

    def active_review_source(self,session_id):
        """SQL-only immutable task binding; usable by the closed Hermes worker."""
        if self._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:return None
        current=self._exercise(self._store.db,session_id)['current_attempt']
        row=self._attempt_role(current)
        if not row or row['role']!='novel_execution':return None
        intent=self._store.db.execute('SELECT source_session,status FROM evidence_intents WHERE id=?',(row['intent_id'],)).fetchone()
        if not intent:raise ContractError('review_task_intent_missing')
        row={**dict(row),**dict(intent)}
        if row['target_session']!=session_id or row['status']!='bound':raise ContractError('review_task_binding_invalid')
        expected=self._role_binding(session_id,row['source_session'],'novel_execution')
        if strict_json(row['binding_json'])!=expected:raise ContractError('review_task_binding_changed')
        return row['source_session']

    def _attempt_role(self,identity):
        for _ in range(32):
            if identity is None:return None
            role=self._store.db.execute('SELECT * FROM attempt_roles WHERE attempt_id=?',(identity,)).fetchone()
            if role:return role
            parent=self._store.db.execute('SELECT parent_id FROM attempts WHERE id=?',(identity,)).fetchone()
            if not parent:return None
            identity=parent[0]
        raise ContractError('review_attempt_parent_cycle')

    def _task_package(self,session_id):
        return self.imported_package(self.active_review_source(session_id) or session_id)

    def _slot_proof(self,db,target,slot):
        row=db.execute('''SELECT a.*,r.target_session,r.role,c.episode_id,r.binding_json,c.completed_at created_at FROM slots s
            JOIN attempts a ON a.id=s.attempt_id JOIN attempt_roles r ON r.attempt_id=a.id
            JOIN evidence_completions c ON c.attempt_id=a.id
            WHERE s.session_id=? AND s.name=?''',(target,slot)).fetchone()
        if (not row or not row['eligible'] or not row['unaided'] or row['status']!='correct'
                or row['kind']!='initial' or row['parent_id'] is not None or row['hint_level'] not in ('none','H0')
                or row['source_visibility']!='hidden' or row['target_session']!=target or row['role']!=slot):
            raise ContractError('review_independent_evidence_missing')
        saved=strict_json(row['binding_json'])
        if row['session_id']!=target or saved!=self._role_binding(target,saved.get('source_session'),slot):
            raise ContractError('review_evidence_binding_changed')
        if db.execute('SELECT count(*) FROM slots WHERE attempt_id=?',(row['id'],)).fetchone()[0]!=1:
            raise ContractError('review_attempt_reused')
        return dict(row)

    def _novel_allowed(self,db,target,source,*,current_attempt=None):
        from learning_os.ingestion.library import challenge
        self._slot_proof(db,target,'closed_production')
        a=self.state(target);b=self.state(source)
        if (target==source or not a['stopped'] or 'novel_execution' not in a['target']['required_slots']
                or 'novel_execution' in a['slots'] or b['stopped'] or b['phase'] not in ('Input','ClosedAttempt')):
            raise ContractError('novel_execution_not_authorized')
        self._role_binding(target,source,'novel_execution')
        wanted=challenge(self.imported_package(source))
        if wanted is None or wanted==challenge(self.imported_package(target)):
            raise ContractError('novel_challenge_required')
        if self.answer_exposed(source) or self.prior_challenge_assistance(source):
            raise ContractError('novel_independence_unavailable')
        for row in db.execute('''SELECT a.id,p.manifest_json,r.binding_json FROM attempts a JOIN session_packages s ON s.session_id=a.session_id
            JOIN exercise_packages p ON p.hash=s.package_hash LEFT JOIN attempt_roles r ON r.attempt_id=a.id'''):
            value=strict_json(row['manifest_json'])
            role=self._attempt_role(row['id'])
            if role:
                source_id=strict_json(role['binding_json'])['source_session']
                value=self.imported_package(source_id)
            if row['id']!=current_attempt and challenge(value)==wanted:
                raise ContractError('novel_challenge_already_attempted')

    def assign_novel(self,target,source,request_id):
        self._episode()
        if type(request_id) is not str or not 1<=len(request_id)<=128:raise ContractError('review_request_invalid')
        with self._store.transaction() as db:
            proof=encoded(self._role_binding(target,source,'novel_execution'))
            previous=db.execute('SELECT * FROM evidence_intents WHERE id=?',(request_id,)).fetchone()
            if previous:
                if (previous['target_session'],previous['source_session'],previous['binding_json'],previous['status'])!=(target,source,proof,'pending'):
                    raise ContractError('review_request_replay_conflict')
                return previous['close_token']
            self._novel_allowed(db,target,source)
            if self.state(source)['phase']!='Input' or self.state(source)['current_attempt']:
                raise ContractError('novel_attempt_already_started')
            token=secrets.token_hex(24)
            db.execute('INSERT INTO evidence_intents VALUES(?,?,?,?,?,?,?,?)',
                (request_id,target,source,'novel_execution',self._episode()[0],proof,token,'pending'))
            return token

    def _attach_attempt_role(self,db,exercise,identity,parent):
        if (parent is not None or db.execute('SELECT version FROM metadata').fetchone()[0]!=5
                or getattr(self,'_study_episode',None) is None):return
        episode=self._episode()[0]
        from learning_os.harness.exercise_catalog import binding
        if binding(self._store,exercise['session_id'])['source_kind']!='reviewed_exercise':return
        proof=self._role_binding(exercise['session_id'],exercise['session_id'],'closed_production')
        db.execute('INSERT INTO attempt_roles VALUES(?,NULL,?,?,?,?,?)',
            (identity,exercise['session_id'],'closed_production',episode,encoded(proof),now().isoformat()))

    def begin_novel(self,target,request_id,proof):
        from learning_os.harness.session_lifecycle import _ClosureProof
        self._episode()
        with self._store.transaction() as db:
            row=db.execute('SELECT * FROM evidence_intents WHERE id=?',(request_id,)).fetchone()
            if (not row or row['target_session']!=target or row['role']!='novel_execution'
                    or row['episode_id']!=self._episode()[0] or type(proof) is not _ClosureProof
                    or proof.token!=row['close_token']):raise ContractError('novel_closure_unverified')
            if row['status']=='bound':return
            if row['status']!='pending':raise ContractError('review_request_consumed')
            self._novel_allowed(db,target,row['source_session'])
            expected=self._role_binding(target,row['source_session'],'novel_execution')
            if encoded(expected)!=row['binding_json']:raise ContractError('review_intent_binding_changed')
            from learning_os.ingestion.source_pages import verify_document
            self._verify_bound_source(db,target)
            source=self.imported_package(row['source_session']);verify_document(self._store,source['source_hash'])
            self._begin_role_attempt(db,target,row,expected)

    def _begin_role_attempt(self,db,target,intent,binding):
        details=self._details(db,target)
        if not details['source_revoked'] or not details['closed_boundary']:
            raise ContractError('review_source_boundary_missing')
        previous=db.execute('SELECT * FROM drafts WHERE session_id=?',(target,)).fetchone()
        if previous:
            db.execute('INSERT OR IGNORE INTO evidence_draft_archive VALUES(?,?,?,?,?,?,?)',
                tuple(previous[k] for k in ('session_id','attempt_id','revision','production','values_json','request_id','body_hash')))
        exercise=self._exercise(db,target);exercise['hint_level']='none'
        saved=self._study_episode;self._study_episode=None
        try:identity=self._new_attempt(db,exercise)
        finally:self._study_episode=saved
        db.execute('INSERT INTO attempt_roles VALUES(?,?,?,?,?,?,?)',
            (identity,intent['id'],target,intent['role'],saved,encoded(binding),now().isoformat()))
        db.execute("UPDATE evidence_intents SET status='bound' WHERE id=?",(intent['id'],))
        db.execute("UPDATE exercises SET phase='ClosedAttempt',stopped=0,hint_level='none' WHERE session_id=?",(target,))
        db.execute('UPDATE session_details SET end_reason=NULL WHERE session_id=?',(target,))
        db.execute('INSERT INTO accepted_turns VALUES(?,?,?,?)',(target,intent['id'],self.canonical(target,'attempt'),'attempt'))

    def _record_slot(self,db,session_id,identity,eligible,status):
        role=None
        if db.execute('SELECT version FROM metadata').fetchone()[0]==5:
            role=self._attempt_role(identity)
            if role and status!='incomplete' and getattr(self,'_study_episode',None) is not None:
                if now()<date(self._episode()[1]):raise ContractError('review_clock_not_forward')
                db.execute('INSERT OR IGNORE INTO evidence_completions VALUES(?,?,?)',
                    (identity,self._episode()[0],now().isoformat()))
            if role and role['role']!='closed_production' and status!='incomplete':
                db.execute('INSERT OR IGNORE INTO review_results VALUES(?,?,?,?,?,?)',
                    (identity,role['target_session'],role['role'],status,int(eligible),now().isoformat()))
        if not eligible:return
        target=role['target_session'] if role else session_id;slot=role['role'] if role else 'closed_production'
        if slot=='review':return # Review history is not a fourth mastery slot.
        state=self.state(target)
        if slot not in state['target']['required_slots']:
            if role is None:return # Legacy targets do not acquire new slots.
            raise ContractError('review_slot_not_declared')
        if role:
            proof=strict_json(role['binding_json'])
            if target!=session_id or proof!=self._role_binding(target,proof.get('source_session'),slot):
                raise ContractError('review_role_binding_changed')
        used=db.execute('SELECT session_id,name FROM slots WHERE attempt_id=?',(identity,)).fetchone()
        if used:
            if tuple(used)!=(target,slot):raise ContractError('review_attempt_reused')
            return
        db.execute('INSERT OR IGNORE INTO slots VALUES(?,?,?)',(target,slot,identity))

    def _retrieval_allowed(self,db,target):
        episode,started=self._episode();state=self.state(target)
        if not state['stopped'] or state['target']['retention']!='fluente':raise ContractError('retrieval_not_authorized')
        required=state['target']['required_slots']
        if tuple(required)!=('closed_production','novel_execution','later_retrieval'):
            raise ContractError('retrieval_domain_slots_unsupported')
        proofs=[self._slot_proof(db,target,s) for s in ('closed_production','novel_execution')]
        if state['mastered']:proofs.append(self._slot_proof(db,target,'later_retrieval'))
        last=db.execute('''SELECT c.episode_id,c.completed_at created_at FROM review_results r
            JOIN evidence_completions c ON c.attempt_id=r.attempt_id WHERE r.target_session=? AND r.role IN ('later_retrieval','review')
            ORDER BY r.rowid DESC LIMIT 1''',(target,)).fetchone()
        if last:proofs.append(dict(last))
        if any(r['episode_id']==episode or date(started)<=date(r['created_at']) for r in proofs):
            raise ContractError('retrieval_requires_later_study_episode')
        from learning_os.ingestion.catalog import exposed
        if exposed(self._store,self.imported_package(target)['package_hash']) or self.prior_challenge_assistance(target,base=True):
            raise ContractError('retrieval_independence_unavailable')
        return 'review' if state['mastered'] else 'later_retrieval'

    def prepare_retrieval(self,target,request_id,*,schedule_id=None):
        self._episode()
        if type(request_id) is not str or not 1<=len(request_id)<=128:raise ContractError('review_request_invalid')
        with self._store.transaction() as db:
            role=self._retrieval_allowed(db,target);proof=encoded(self._role_binding(target,target,role))
            old=db.execute('SELECT * FROM evidence_intents WHERE id=?',(request_id,)).fetchone()
            if old:
                if (old['target_session'],old['source_session'],old['role'],old['episode_id'],old['binding_json'],old['status'])!=(target,target,role,self._episode()[0],proof,'pending'):
                    raise ContractError('review_request_replay_conflict')
                planned=db.execute('SELECT schedule_id FROM review_intent_schedules WHERE intent_id=?',(request_id,)).fetchone()
                if (planned[0] if planned else None)!=schedule_id:raise ContractError('review_request_replay_conflict')
                return old['close_token']
            if schedule_id is not None:
                if type(schedule_id) is not str or role!='review':raise ContractError('review_schedule_not_authorized')
                planned=db.execute('SELECT target_session,due_at FROM review_schedules WHERE id=?',(schedule_id,)).fetchone()
                if not planned or planned['target_session']!=target or date(planned['due_at'])>now():
                    raise ContractError('review_schedule_not_due')
                if db.execute('''SELECT 1 FROM review_intent_schedules r JOIN evidence_intents i ON i.id=r.intent_id
                    WHERE r.schedule_id=? AND i.status!='abandoned' ''',(schedule_id,)).fetchone():raise ContractError('review_schedule_consumed')
            token=secrets.token_hex(24)
            db.execute('INSERT INTO evidence_intents VALUES(?,?,?,?,?,?,?,?)',
                (request_id,target,target,role,self._episode()[0],proof,token,'pending'))
            if schedule_id is not None:db.execute('INSERT INTO review_intent_schedules VALUES(?,?)',(request_id,schedule_id))
            return token

    def begin_retrieval(self,target,request_id,proof):
        from learning_os.harness.session_lifecycle import _ClosureProof
        self._episode()
        with self._store.transaction() as db:
            row=db.execute('SELECT * FROM evidence_intents WHERE id=?',(request_id,)).fetchone()
            if (not row or row['target_session']!=target or row['source_session']!=target
                    or row['episode_id']!=self._episode()[0] or type(proof) is not _ClosureProof
                    or proof.token!=row['close_token']):raise ContractError('retrieval_closure_unverified')
            if row['status']=='bound':return
            if row['status']!='pending':raise ContractError('retrieval_request_consumed')
            role=self._retrieval_allowed(db,target);binding=self._role_binding(target,target,role)
            if row['binding_json']!=encoded(binding):raise ContractError('review_intent_binding_changed')
            self._verify_bound_source(db,target)
            details=self._details(db,target)
            if not details['source_revoked'] or not details['closed_boundary']:
                raise ContractError('retrieval_source_boundary_missing')
            self._begin_role_attempt(db,target,row,binding)

    def _mastery_digest(self,db,target):
        state=self.state(target)
        if state['target']['retention']!='fluente':raise ContractError('review_requires_fluent_retention')
        if not state['mastered']:raise ContractError('review_mastery_not_granted')
        proof=[self._slot_proof(db,target,name) for name in state['target']['required_slots']]
        if len({r['id'] for r in proof})!=len(proof):raise ContractError('review_attempt_reused')
        return hashlib.sha256(encoded(proof).encode()).hexdigest()

    def schedule_review(self,target,request_id,due_at):
        self._episode()
        if type(request_id) is not str or not 1<=len(request_id)<=128:raise ContractError('review_request_invalid')
        with self._store.transaction() as db:
            digest=self._mastery_digest(db,target)
            old=db.execute('SELECT target_session,due_at,evidence_hash FROM review_schedules WHERE id=?',(request_id,)).fetchone()
            if old:
                if tuple(old)!=(target,due_at,digest):raise ContractError('review_schedule_replay_conflict')
                return {'id':request_id,'due_at':due_at}
            if not self.state(target)['stopped'] or date(due_at)<=now():raise ContractError('review_future_date_required')
            db.execute('INSERT INTO review_schedules VALUES(?,?,?,?,?,?)',
                (request_id,target,due_at,now().isoformat(),digest,self._episode()[0]))
            return {'id':request_id,'due_at':due_at}

    def review_state(self,target):
        self._review_store()
        with self._store.lock:
            rows=[dict(r) for r in self._store.db.execute('SELECT id,due_at FROM review_schedules WHERE target_session=? ORDER BY rowid',(target,))]
            for row in rows:
                result=self._store.db.execute('''SELECT r.result,r.eligible FROM review_intent_schedules s
                    JOIN attempt_roles a ON a.intent_id=s.intent_id JOIN review_results r ON r.attempt_id=a.attempt_id
                    WHERE s.schedule_id=? ORDER BY r.rowid DESC LIMIT 1''',(row['id'],)).fetchone()
                row['outcome']=dict(result) if result else None
            status='unavailable'
            if rows:status='completed_choose_date' if rows[-1]['outcome'] else 'due' if date(rows[-1]['due_at'])<=now() else 'scheduled'
            elif self.state(target)['mastered'] and self.state(target)['target']['retention']=='fluente':status='choose_explicit_date'
            evidence=[]
            for attempt in self.attempts(target):
                role=self._attempt_role(attempt['id'])
                from learning_os.harness.contracts import HINTS
                hints=[attempt['hint_level'],*[r[0] for r in self._store.db.execute(
                    'SELECT hint_level FROM attempt_assistance WHERE attempt_id=?',(attempt['id'],))]]
                if role:evidence.append({'role':role['role'],'status':attempt['status'],
                    'independent':bool(attempt['eligible'] and attempt['kind']=='initial' and attempt['status']=='correct'),
                    'hint_level':max(hints,key=HINTS.index)})
            return {'status':status,'schedules':rows,'automatic_dates':False,'evidence':evidence}
