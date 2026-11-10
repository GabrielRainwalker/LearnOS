"""Domain binding for the existing lifecycle; no parallel state machine."""
import json
from dataclasses import asdict
from learning_os.harness.evidence import encoded
from learning_os.harness.session_lifecycle import failure
from learning_os.harness.library_session import LibrarySession


class ImportedSession(LibrarySession):
    def _catalog_begin(self,session_id):
        # Phase 6A binds historical sessions only. New v4 session creation waits
        # for the separately approved/certified session integration.
        if self._store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
            from learning_os.harness.exercise_catalog import binding
            binding(self._store,session_id)

    def imported_package(self, session_id):
        db=self._store.db
        version=db.execute('SELECT version FROM metadata').fetchone()[0]
        if version not in (3,4,5): return None
        if version in (4,5):
            from learning_os.harness.exercise_catalog import binding
            binding(self._store,session_id)
        row=db.execute('SELECT package_hash FROM session_packages WHERE session_id=?',(session_id,)).fetchone()
        if not row: return None
        from learning_os.ingestion.catalog import package
        try: return package(self._store,row[0])
        except ValueError: raise failure('source_not_authorized') from None

    def quantities(self,session_id):
        return tuple(field.name for field in self.domain_pack(session_id).input_fields)

    def domain_pack(self,session_id):
        from learning_os.harness.domain_binding import resolve_pack
        return resolve_pack(self,session_id)

    def canonical(self,session_id,action,hint='none'):
        return self.domain_pack(session_id).canonical(action,hint)

    def answer_exposed(self,session_id):
        if self._store.db.execute('SELECT version FROM metadata').fetchone()[0]==5:
            source=self.active_review_source(session_id)
            if source is not None:session_id=source
        if not self.imported_package(session_id): return False
        from learning_os.ingestion.catalog import exposed
        identity=self._store.db.execute('SELECT package_hash FROM session_packages WHERE session_id=?',(session_id,)).fetchone()[0]
        return exposed(self._store,identity)

    def domain_verify(self,session_id,values,production=None):
        return self.domain_pack(session_id).verify(values,production)

    def begin_imported(self,session_id,identity):
        from learning_os.domains.arithmetic import target
        from learning_os.ingestion.catalog import package,require_review_closed
        self._catalog_begin(session_id)
        with self._store.transaction() as db:
            package(self._store,identity)
            require_review_closed(self._store,identity)
            previous=db.execute('SELECT package_hash FROM session_packages WHERE session_id=?',(session_id,)).fetchone()
            if previous:
                if previous[0]!=identity: raise failure('session_already_bound')
                self.imported_package(session_id)
                return
            t=target()
            if db.execute('SELECT 1 FROM exercises WHERE session_id=? OR (target_id=? AND item_id=?)',
                          (session_id,t.target_id,t.item_id)).fetchone(): raise failure('item_already_bound_resume_existing_exercise')
            db.execute('INSERT INTO exercises VALUES(?,?,?,?,?,?,?,?,?)',
                (session_id,t.target_id,t.item_id,encoded(asdict(t)),'Input','none','visible',None,0))
            db.execute('INSERT INTO session_details(session_id,package_hash,reading_provenance) VALUES(?,?,?)',
                (session_id,identity,'reviewed_translation_and_original'))
            db.execute('INSERT INTO session_packages VALUES(?,?)',(session_id,identity))

    def _verify_bound_source(self,db,session_id):
        package=self.imported_package(session_id)
        if package:
            if package.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):return super()._verify_bound_source(db,session_id)
            details=self._details(db,session_id)
            identity=db.execute('SELECT package_hash FROM session_packages WHERE session_id=?',(session_id,)).fetchone()[0]
            if details['package_hash']!=identity: raise failure('source_not_authorized')
            return package
        return super()._verify_bound_source(db,session_id)

    def _persisted_source_boundary(self,db,session_id):
        if db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
            from learning_os.harness.domain_binding import request_binding
            request_binding(self,session_id)
            return
        if self.imported_package(session_id):
            self._verify_bound_source(db,session_id)
            d=self._details(db,session_id)
            if not d['closed_boundary'] or not d['source_revoked']: raise failure('source_closure_not_verified')
            return
        return super()._persisted_source_boundary(db,session_id)

    def source_view(self,session_id):
        package=self.imported_package(session_id)
        if not package: return super().source_view(session_id)
        if package.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):return super().source_view(session_id)
        with self._store.lock:
            state=self._exercise(self._store.db,session_id)
            details=self._details(self._store.db,session_id)
            if state['phase']!='Input' or state['source_visibility']!='visible' or state['stopped'] or details['source_revoked']:
                raise failure('source_access_revoked')
            from learning_os.ingestion.catalog import expose
            from learning_os.harness.grounding import public_view
            identity=details['package_hash']
            expose(self._store,identity,'statement','statement:'+session_id)
            return {'package_hash':identity,'source':{'label':'Kiselev · exemplo resolvido adaptado · original em inglês'},
                'evidence':[{'id':identity+':statement','verbatim':package['statement'],'locator':package['locator'],'confidence':'high'}],
                'translation':package['translation'],'translation_label':package['translation_label'],'support_status':'single_source',
                'synthesis':public_view(self._store,[identity+':statement'])}

    def _catalogue_choices(self,db,session_id,state):
        if self.domain_pack(session_id).representation!='three_addend_equality':
            return super()._catalogue_choices(db,session_id,state)
        attempt=self._attempt(db.execute('SELECT * FROM attempts WHERE id=?',(state['current_attempt'],)).fetchone())
        if attempt and attempt['status']=='incorrect':
            if state['phase']=='Intervene': return ['stop','retry']
            if (state['phase']=='Diagnose' and attempt['verification'].get('checks')=={'total_matches':False}
                    and not db.execute("SELECT 1 FROM accepted_turns WHERE session_id=? AND action_kind='hint'",(session_id,)).fetchone()
                    and state['hint_level'] in ('none','H0','H1')): return ['stop','hint:H1']
        return ['stop']

    def complete_summary(self,session_id):
        value=self.imported_package(session_id)
        if value and value.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):return super().complete_summary(session_id)
        result=super().complete_summary(session_id)
        if self.imported_package(session_id):
            result['prior_answer_exposure']=self.answer_exposed(session_id)
            if self._store.db.execute('SELECT version FROM metadata').fetchone()[0] in (4,5):
                from learning_os.harness.exercise_catalog import exposure_kinds,KISELEV
                result['exposure_kinds']=exposure_kinds(self._store,KISELEV)
            else:
                # v3 has only this imported item; keep its conservative legacy
                # accounting until explicit, transactional v4 attribution.
                result['exposure_kinds']=[row[0] for row in self._store.db.execute(
                    'SELECT DISTINCT kind FROM answer_exposures ORDER BY kind')]
            attempts=self.attempts(session_id)
            if attempts and attempts[-1]['status']=='correct' and attempts[-1]['kind']=='initial' and self.answer_exposed(session_id):
                result['result']='answer_exposed_numerical_success'
        return result
