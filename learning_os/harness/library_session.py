"""Reviewed extensions of the existing lifecycle, not another controller."""
from dataclasses import asdict

from learning_os.harness.evidence import encoded
from learning_os.harness.reviews import Reviews


class LibrarySession(Reviews):
    def begin_library(self,session_id,package_hash):
        from learning_os.harness.session_lifecycle import failure
        from learning_os.ingestion.library import library_package,descriptor
        from learning_os.ingestion.catalog import require_review_closed
        from learning_os.domains.extended_packs import build_pack
        from learning_os.harness.exercise_catalog import validate_catalog
        if type(session_id) is not str or not session_id.strip():raise failure('invalid_session')
        if self._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:
            raise failure('learning_migration_required')
        with self._store.transaction() as db:
            value=library_package(self._store,package_hash);require_review_closed(self._store,package_hash)
            entry=descriptor(value,package_hash);target=build_pack(value['domain_spec']).target()
            previous=db.execute('SELECT package_hash FROM session_packages WHERE session_id=?',(session_id,)).fetchone()
            if previous:
                if previous[0]!=package_hash:raise failure('session_already_bound')
                validate_catalog(self._store);return
            if db.execute('SELECT 1 FROM exercises WHERE session_id=? OR (target_id=? AND item_id=?)',
                          (session_id,target.target_id,target.item_id)).fetchone():
                raise failure('item_already_bound_resume_existing_exercise')
            db.execute('INSERT INTO exercises VALUES(?,?,?,?,?,?,?,?,?)',
                (session_id,target.target_id,target.item_id,encoded(asdict(target)),'Input','none','visible',None,0))
            db.execute('INSERT INTO session_details(session_id,package_hash,reading_provenance) VALUES(?,?,?)',
                (session_id,package_hash,'reviewed_original_and_translation'))
            db.execute('INSERT INTO session_packages VALUES(?,?)',(session_id,package_hash))
            db.execute('INSERT INTO catalog_bindings VALUES(?,?,?)',(session_id,entry['catalog_id'],entry['logical_id']))
            validate_catalog(self._store)

    def _verify_bound_source(self,db,session_id):
        value=self.imported_package(session_id)
        if value and value.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):
            from learning_os.harness.session_lifecycle import failure
            from learning_os.ingestion.source_pages import verify_document
            if self._details(db,session_id)['package_hash']!=value['package_hash']:
                raise failure('source_not_authorized')
            verify_document(self._store,value['source_hash'])
            from learning_os.ingestion.grounding import verify_bound
            verify_bound(self._store,value['package_hash'])
            source=self.active_review_source(session_id)
            if source:
                active=self.imported_package(source)
                verify_document(self._store,active['source_hash']);verify_bound(self._store,active['package_hash'])
            return value
        return super()._verify_bound_source(db,session_id)

    def source_view(self,session_id):
        value=self.imported_package(session_id)
        if not value or value.get('schema') not in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):return super().source_view(session_id)
        from learning_os.harness.session_lifecycle import failure
        from learning_os.ingestion.library import reading_view
        with self._store.lock:
            state=self.state(session_id);details=self._details(self._store.db,session_id)
            if state['phase']!='Input' or state['source_visibility']!='visible' or details['source_revoked'] or state['stopped']:
                raise failure('source_access_revoked')
            self._verify_bound_source(self._store.db,session_id)
            return reading_view(self._store,value['package_hash'],'statement:'+session_id)

    def _catalogue_choices(self,db,session_id,state):
        value=self.imported_package(session_id)
        if not value or value.get('schema') not in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):return super()._catalogue_choices(db,session_id,state)
        attempt=self.attempt(state['current_attempt']) if state['current_attempt'] else None
        if attempt and attempt['status']=='incorrect':
            if state['phase']=='Intervene':return ['stop','retry']
            role=self._attempt_role(state['current_attempt'])
            used=(self.prior_challenge_assistance(session_id) if role else
                  db.execute("SELECT 1 FROM accepted_turns WHERE session_id=? AND action_kind='hint'",(session_id,)).fetchone())
            failed={k for k,v in attempt['verification'].get('checks',{}).items() if v is False}
            quantity={f.name for f in self.domain_pack(session_id).input_fields}
            if state['phase']=='Diagnose' and not used and failed==quantity and state['hint_level'] in ('none','H0','H1'):
                return ['stop','hint:H1']
        return ['stop']

    def prior_challenge_assistance(self,session_id,*,base=False):
        if self._store.db.execute('SELECT version FROM metadata').fetchone()[0]!=5:return False
        from learning_os.ingestion.library import challenge
        from learning_os.harness.contracts import strict_json
        db=self._store.db
        value=self.imported_package(session_id) if base else self._task_package(session_id)
        if not value:return False
        signature=challenge(value)
        if signature is None:return False
        for attempt in db.execute('''SELECT DISTINCT a.id,a.session_id FROM attempts a LEFT JOIN attempt_assistance h ON h.attempt_id=a.id
            WHERE h.hint_level NOT IN ('none','H0') OR a.hint_level NOT IN ('none','H0')'''):
            role=self._attempt_role(attempt['id'])
            source=strict_json(role['binding_json'])['source_session'] if role else attempt['session_id']
            package=self.imported_package(source)
            if package and challenge(package)==signature:return True
        for previous in db.execute('''SELECT p.manifest_json FROM exercise_packages p
            JOIN session_packages s ON s.package_hash=p.hash JOIN exercises e ON e.session_id=s.session_id
            WHERE e.hint_level NOT IN ('none','H0') AND NOT EXISTS(SELECT 1 FROM attempt_assistance h
              JOIN attempts a ON a.id=h.attempt_id WHERE a.session_id=e.session_id)'''):
            if signature is not None and challenge(strict_json(previous[0]))==signature:return True
        return False

    def complete_summary(self,session_id):
        result=super().complete_summary(session_id)
        value=self.imported_package(session_id)
        if value and value.get('schema') in ('reviewed-exercise-v1','reviewed-derived-practice-v1'):
            from learning_os.harness.exercise_catalog import exposure_kinds
            pack=self.domain_pack(session_id)
            result['verification_scope']=pack.descriptor()['verification_scope']
            result['prior_answer_exposure']=self.answer_exposed(session_id)
            result['prior_challenge_assistance']=self.prior_challenge_assistance(session_id)
            result['exposure_kinds']=exposure_kinds(self._store,value['domain_spec']['logical_id'])
            attempts=self.attempts(session_id)
            if attempts and attempts[-1]['status']=='correct' and attempts[-1]['kind']=='initial' and result['prior_answer_exposure']:
                result['result']='answer_exposed_numerical_success'
            if pack.representation=='trusted_reference_trace':
                result['result']={'independent_numerical_success':'independent_trace_success',
                    'assisted_correction':'assisted_trace_correction',
                    'answer_exposed_numerical_success':'answer_exposed_trace_success'}.get(result['result'],result['result'])
        return result
