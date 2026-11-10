"""Trusted operations on the SAME harness state/tables, never model tools.

The browser owner supplies a private in-process closure proof. An HTTP body,
model argument or stored JSON cannot instantiate it.
"""
import hashlib
import json
import secrets
from dataclasses import asdict, dataclass

from learning_os.harness.contracts import ponder_target, ContractError, QUANTITIES
from learning_os.harness.evidence import load_package, encoded


def failure(code):
    from learning_os.harness.policy import PolicyError
    return PolicyError(code)


@dataclass(frozen=True)
class _ClosureProof:
    token: str


class SessionLifecycle:
    def _persisted_source_boundary(self, db, session_id):
        details=self._details(db,session_id)
        if db.execute('SELECT version FROM metadata').fetchone()[0] in (3,4,5):
            self._verify_bound_source(db,session_id)
            if not details['closed_boundary'] or not details['source_revoked']: raise failure('source_closure_not_verified')
            return
        rows={table:sorted(tuple(row) for row in db.execute('SELECT * FROM '+table))
              for table in ('sources','source_evidence','source_claims','source_links')}
        digest=hashlib.sha256(encoded(rows).encode()).hexdigest()
        if (details['package_hash']!='d550a57ea721bd3f1e686d6532db11b4b8d45deec41358bc397f6b7e54a3d134'
                or digest!='09eaf499637a2adcac566f9682a19456870f7eb88e2453893d9d8a400177613c'):
            raise failure('source_not_authorized')
        if not details['closed_boundary'] or not details['source_revoked']:
            raise failure('source_closure_not_verified')

    def verify_sources(self, session_id):
        with self._store.lock:self._verify_bound_source(self._store.db,session_id)

    def _details(self, db, session_id):
        row=db.execute('SELECT * FROM session_details WHERE session_id=?',(session_id,)).fetchone()
        if not row: raise failure('complete_session_not_bound')
        return dict(row)

    @staticmethod
    def _package_rows(package):
        s=package['source']
        return {
            'sources':[(s['id'],s['hash'],s['label'],s['role'],s['lineage'])],
            'source_evidence':[(e['id'],e['source_id'],encoded(e['locator']),e['verbatim'],
                                e['modality'],e['confidence'],e['method']) for e in package['evidence']],
            'source_claims':[(c['id'],c['normalized_text'],c['support_status']) for c in package['claims']],
            'source_links':[(l['claim_id'],l['evidence_id'],l['anchor'],l['equivalence']) for l in package['links']]}

    def _verify_bound_source(self, db, session_id):
        try: package=load_package()
        except ValueError: raise failure('source_not_authorized') from None
        if self._details(db,session_id)['package_hash'] != package['package_hash']:
            raise failure('source_not_authorized')
        for table, rows in self._package_rows(package).items():
            # This slice has one tiny authorized package; unexpected records must
            # not become reading content by a SELECT-all or view composition.
            if db.execute('SELECT version FROM metadata').fetchone()[0] in (3,4,5):
                # Scope to the package being validated. Imported private solution
                # evidence must never be composed into another source view.
                actual=[]
                for row in rows:
                    if table=='source_links':
                        found=db.execute('SELECT * FROM source_links WHERE claim_id=? AND evidence_id=?',row[:2]).fetchone()
                    else: found=db.execute('SELECT * FROM '+table+' WHERE id=?',(row[0],)).fetchone()
                    if found:actual.append(tuple(found))
            else: actual=[tuple(row) for row in db.execute('SELECT * FROM '+table)]
            if sorted(actual)!=sorted(rows): raise failure('source_not_authorized')
        return package

    def begin_complete(self, session_id):
        self._catalog_begin(session_id)
        try: package=load_package()
        except ValueError: raise failure('source_not_authorized') from None
        if not isinstance(session_id,str) or not session_id.strip(): raise ContractError('invalid session')
        target=ponder_target()
        with self._store.transaction() as db:
            existing=db.execute('SELECT * FROM exercises WHERE session_id=?',(session_id,)).fetchone()
            if existing and existing['target_json'] != encoded(asdict(target)):
                raise failure('session_already_bound')
            if not existing:
                if db.execute('SELECT 1 FROM exercises WHERE target_id=? AND item_id=?',
                              (target.target_id,target.item_id)).fetchone():
                    raise failure('item_already_bound_resume_existing_exercise')
                db.execute('INSERT INTO exercises VALUES(?,?,?,?,?,?,?,?,?)',
                           (session_id,target.target_id,target.item_id,encoded(asdict(target)),
                            'Input','none','visible',None,0))
            for table, rows in self._package_rows(package).items():
                for row in rows:
                    db.execute('INSERT OR IGNORE INTO '+table+' VALUES('+','.join('?' for _ in row)+')',row)
            db.execute('INSERT OR IGNORE INTO session_details(session_id,package_hash,reading_provenance,source_revoked,closed_boundary) VALUES(?,?,?,?,?)',
                       (session_id,package['package_hash'],'legacy_unrecorded' if existing else 'authorized_view',
                        int(bool(existing)),int(bool(existing))))
            self._verify_bound_source(db,session_id)

    def source_view(self, session_id):
        with self._store.lock:
            db=self._store.db
            state=self._exercise(db,session_id)
            details=self._details(db,session_id)
            if (state['phase']!='Input' or state['source_visibility']!='visible'
                    or state['stopped'] or details['source_revoked']): raise failure('source_access_revoked')
            package=self._verify_bound_source(db,session_id)
            from learning_os.harness.grounding import public_view
            return {**{key:package[key] for key in ('package_hash','source','evidence','support_status')},
                    'synthesis':public_view(self._store,[e['id'] for e in package['evidence']])}

    def reopen_input(self, session_id):
        """Supervisor-only restart, after a new capability and owned browser setup.

        Never called by an HTTP operation or a model tool. A process lock and
        kill-on-supervisor-close Jobs prevent a second active source server.
        """
        with self._store.transaction() as db:
            state=self._exercise(db,session_id)
            details=self._details(db,session_id)
            if state['phase']!='Input' or state['stopped'] or details['closed_boundary'] or state['current_attempt']:
                raise failure('reading_not_authorized')
            self._verify_bound_source(db,session_id)
            db.execute("UPDATE session_details SET source_revoked=0,close_token=NULL,close_request=NULL WHERE session_id=?",(session_id,))
            db.execute("UPDATE exercises SET source_visibility='visible' WHERE session_id=?",(session_id,))

    def revoke_source(self, session_id, request_id):
        if not isinstance(request_id,str) or not request_id: raise failure('missing_request')
        with self._store.transaction() as db:
            state=self._exercise(db,session_id)
            details=self._details(db,session_id)
            if state['phase']!='Input' or state['stopped'] or state['current_attempt']:
                raise failure('reading_not_authorized')
            self._verify_bound_source(db,session_id)
            if details['source_revoked']:
                if details['close_request']==request_id: return details['close_token']
                raise failure('source_closure_in_progress')
            token=secrets.token_hex(24)
            db.execute('UPDATE session_details SET source_revoked=1,close_token=?,close_request=? WHERE session_id=?',
                       (token,request_id,session_id))
            db.execute("UPDATE exercises SET source_visibility='hidden' WHERE session_id=?",(session_id,))
            return token

    def _closure(self, db, session_id, request_id, proof):
        details=self._details(db,session_id)
        if (type(proof) is not _ClosureProof or not details['source_revoked']
                or not details['close_token'] or details['close_request']!=request_id
                or not secrets.compare_digest(proof.token,details['close_token'])):
            raise failure('source_closure_not_verified')
        self._verify_bound_source(db,session_id)

    def start_closed(self, session_id, request_id, proof):
        from learning_os.harness.policy import canonical_instruction
        with self._store.transaction() as db:
            previous=db.execute('SELECT action_kind FROM accepted_turns WHERE session_id=? AND turn_id=?',
                                (session_id,request_id)).fetchone()
            if previous:
                if previous[0]!='attempt': raise failure('conflicting_operation_replay')
                return
            state=self._exercise(db,session_id)
            if state['phase']!='Input' or state['stopped'] or state['current_attempt']:
                raise failure('attempt_start_not_authorized')
            self._closure(db,session_id,request_id,proof)
            db.execute("UPDATE exercises SET phase='ClosedAttempt',source_visibility='hidden' WHERE session_id=?",(session_id,))
            state=self._exercise(db,session_id)
            self._new_attempt(db,state)
            db.execute('UPDATE session_details SET closed_boundary=1,close_token=NULL WHERE session_id=?',(session_id,))
            db.execute('INSERT INTO accepted_turns VALUES(?,?,?,?)',
                       (session_id,request_id,self.canonical(session_id,'attempt'),'attempt'))

    def complete_choices(self, session_id):
        with self._store.lock:
            db=self._store.db
            if not db.execute('SELECT 1 FROM session_details WHERE session_id=?',(session_id,)).fetchone(): return None
            state=self._exercise(db,session_id)
            if state['stopped']: return []
            return self._catalogue_choices(db,session_id,state)

    def _catalogue_choices(self,db,session_id,state):
        """Existing catalogue applicability, also used for historical summaries.

        Closing a session removes executable actions, not the evidence of which
        gap the catalogue supported. This helper never authorizes stopped work.
        """
        attempt=self._attempt(db.execute('SELECT * FROM attempts WHERE id=?',(state['current_attempt'],)).fetchone())
        if state['phase']=='Intervene' and attempt and attempt['status']=='incorrect': return ['stop','retry']
        if state['phase']=='Diagnose' and attempt and attempt['status']=='incorrect':
            failed={name for name,value in attempt['verification'].get('checks',{}).items() if value is False}
            used=db.execute("SELECT 1 FROM accepted_turns WHERE session_id=? AND action_kind='hint'",(session_id,)).fetchone()
            if failed=={'two_theta_deg'} and not used:
                from learning_os.harness.contracts import HINTS
                return ['stop',*['hint:'+h for h in ('H0','H1','H2','H3','H4')
                                  if HINTS.index(h)>=HINTS.index(state['hint_level'])]]
        return ['stop']

    def _validate_complete_turn(self, db, session_id, turn):
        if not db.execute('SELECT 1 FROM session_details WHERE session_id=?',(session_id,)).fetchone(): return
        self._persisted_source_boundary(db,session_id)
        identity='hint:'+turn.hint_level if turn.action_kind=='hint' else turn.action_kind
        if identity not in self.complete_choices(session_id): raise failure('unsupported_intervention')
        # Catalogue applicability is checked, not a diagnosis inferred or replaced
        # from numbers. Other bottlenecks need interventions outside this slice.
        if turn.action_kind in ('hint','retry') and turn.diagnosis!='sem_execucao':
            raise failure('unsupported_intervention')

    def draft(self, session_id):
        with self._store.lock:
            row=self._store.db.execute('SELECT * FROM drafts WHERE session_id=?',(session_id,)).fetchone()
            if row and self._store.db.execute('SELECT version FROM metadata').fetchone()[0]==5:
                current=self._exercise(self._store.db,session_id)['current_attempt']
                role=self._attempt_role(current)
                if role and role['intent_id'] is not None and row['attempt_id']!=current:
                    return {'revision':row['revision'],'production':'','values':{}}
            return {'revision':row['revision'],'production':row['production'],'values':json.loads(row['values_json'])} if row else {'revision':0,'production':'','values':{}}

    def save_draft(self, session_id, request_id, payload):
        if (not isinstance(payload,dict) or set(payload)!={'revision','production','values'}
                or type(payload['revision']) is not int or payload['revision']<0
                or not isinstance(payload['production'],str) or len(payload['production'])>4000
                or not isinstance(payload['values'],dict) or not set(payload['values']).issubset(self.quantities(session_id))
                or any(not isinstance(v,str) or len(v)>80 for v in payload['values'].values())
                or not isinstance(request_id,str) or not request_id): raise ContractError('invalid draft')
        digest=hashlib.sha256(encoded(payload).encode()).hexdigest()
        with self._store.transaction() as db:
            self._details(db,session_id)
            state=self._exercise(db,session_id)
            attempt=self._attempt(db.execute('SELECT * FROM attempts WHERE id=?',(state['current_attempt'],)).fetchone())
            if state['phase']!='ClosedAttempt' or state['stopped'] or not attempt or attempt['status']!='incomplete':
                raise failure('draft_not_authorized')
            self._persisted_source_boundary(db,session_id)
            old=db.execute('SELECT * FROM drafts WHERE session_id=?',(session_id,)).fetchone()
            if old and old['request_id']==request_id:
                if old['body_hash']!=digest: raise failure('conflicting_input_replay')
                return self.draft(session_id)
            if payload['revision']!=(old['revision'] if old else 0): raise failure('stale_draft_revision')
            db.execute('INSERT INTO drafts VALUES(?,?,?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET attempt_id=excluded.attempt_id,revision=excluded.revision,production=excluded.production,values_json=excluded.values_json,request_id=excluded.request_id,body_hash=excluded.body_hash',
                       (session_id,attempt['id'],payload['revision']+1,payload['production'],encoded(payload['values']),request_id,digest))
            return self.draft(session_id)

    def finish_complete(self, session_id, request_id, proof=None):
        from learning_os.harness.policy import canonical_instruction
        with self._store.transaction() as db:
            self._details(db,session_id)
            state=self._exercise(db,session_id)
            if state['stopped']: return
            if state['phase']=='Input': self._closure(db,session_id,request_id,proof)
            result=self.complete_summary(session_id)['result']
            db.execute("UPDATE exercises SET stopped=1,source_visibility='hidden' WHERE session_id=?",(session_id,))
            db.execute('UPDATE session_details SET source_revoked=1,close_token=NULL,end_reason=? WHERE session_id=?',(result,session_id))
            db.execute('INSERT INTO accepted_turns VALUES(?,?,?,?)',(session_id,request_id,canonical_instruction('stop'),'stop'))

    def complete_summary(self, session_id):
        with self._store.lock:
            details=self._details(self._store.db,session_id)
            state=self.state(session_id)
            attempts=self.attempts(session_id)
            current=attempts[-1] if attempts else None
            result='incomplete_work'
            if current and current['status']=='correct':
                result='independent_numerical_success' if current['kind']=='initial' and current['eligible'] else 'assisted_correction'
            elif current and current['status']=='incorrect':
                result='unsupported_gap' if self._catalogue_choices(self._store.db,session_id,state)==['stop'] else 'incorrect_work'
            return {'closed':state['stopped'],'result':details['end_reason'] or result,
                    'attempt_count':len(attempts),'hint_level':state['hint_level'],
                    'independent_evidence_recorded':'closed_production' in state['slots'],
                    'mastery_requirements_met':state['mastered'],
                    'unmet_requirements':[{'closed_production':'Produção independente com a fonte fechada',
                        'novel_execution':'Execução independente de item novo','later_retrieval':'Recuperação posterior independente'}[slot]
                        for slot in state['target']['required_slots'] if slot not in state['slots']],
                    'verification_scope':'numeric_and_minimum_format_only','review_status':'unavailable',
                    'reading_provenance':details['reading_provenance']}

