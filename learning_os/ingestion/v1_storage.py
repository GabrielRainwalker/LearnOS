"""Explicit v4 -> v5 provenance extension in the existing learner database.

Opening v4 never calls this migration. No old rows, attempts, source exposure
scopes, catalog identities or financial journals are rewritten. New tables are
inactive storage until source review and shared-harness integration succeed.
"""
import hashlib

SCHEMA = """
CREATE TABLE learning_extension(id INTEGER PRIMARY KEY CHECK(id=1),
 version INTEGER NOT NULL CHECK(version=1),ddl_hash TEXT NOT NULL);
CREATE TABLE source_pages(
 source_hash TEXT NOT NULL REFERENCES source_documents(hash),pdf_page INTEGER NOT NULL CHECK(pdf_page>0),
 extractor_hash TEXT NOT NULL CHECK(length(extractor_hash)=64),page_hash TEXT NOT NULL CHECK(length(page_hash)=64),
 extractor_json TEXT NOT NULL,page_label TEXT NOT NULL,text TEXT NOT NULL CHECK(length(text)<=100000),
 image BLOB NOT NULL,PRIMARY KEY(source_hash,pdf_page,extractor_hash));
CREATE TABLE source_spans(
 id TEXT PRIMARY KEY CHECK(length(id)=64),source_hash TEXT NOT NULL,pdf_page INTEGER NOT NULL,
 extractor_hash TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('statement','reading','solution')),
 start INTEGER NOT NULL CHECK(start>=0),end INTEGER NOT NULL CHECK(end>start),
 span_hash TEXT NOT NULL CHECK(length(span_hash)=64),
 FOREIGN KEY(source_hash,pdf_page,extractor_hash) REFERENCES source_pages(source_hash,pdf_page,extractor_hash));
CREATE TABLE source_locations(source_hash TEXT NOT NULL REFERENCES source_documents(hash),
 path TEXT NOT NULL,identity_hash TEXT NOT NULL CHECK(length(identity_hash)=64),PRIMARY KEY(source_hash,path));
CREATE TABLE source_access_log(view_id TEXT PRIMARY KEY,source_hash TEXT NOT NULL,
 pdf_page INTEGER NOT NULL,extractor_hash TEXT NOT NULL,page_hash TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind='answer_page'),image_hash TEXT NOT NULL CHECK(length(image_hash)=64),
 FOREIGN KEY(source_hash,pdf_page,extractor_hash) REFERENCES source_pages(source_hash,pdf_page,extractor_hash));
CREATE TABLE source_delivery_exposures(exposure_id INTEGER NOT NULL REFERENCES answer_exposures(id),
 source_hash TEXT NOT NULL REFERENCES source_documents(hash),pdf_page INTEGER NOT NULL CHECK(pdf_page>=0),
 start INTEGER NOT NULL CHECK(start>=0),end INTEGER NOT NULL CHECK(end>start OR (start=0 AND end=-1)),
 PRIMARY KEY(exposure_id,source_hash,pdf_page,start,end));
CREATE TABLE grounding_drafts(hash TEXT PRIMARY KEY CHECK(length(hash)=64),manifest_json TEXT NOT NULL);
CREATE TABLE grounding_approvals(hash TEXT PRIMARY KEY REFERENCES grounding_drafts(hash),
 reviewed_hash TEXT NOT NULL,reviewer TEXT NOT NULL CHECK(reviewer='local_owner'));
CREATE TABLE grounding_closures(hash TEXT PRIMARY KEY REFERENCES grounding_approvals(hash),
 verified INTEGER NOT NULL CHECK(verified IN (0,1)));
CREATE TABLE study_episodes(id TEXT PRIMARY KEY,started_at TEXT NOT NULL);
CREATE TABLE evidence_intents(id TEXT PRIMARY KEY,target_session TEXT NOT NULL REFERENCES exercises(session_id),
 source_session TEXT NOT NULL REFERENCES exercises(session_id),role TEXT NOT NULL CHECK(role IN ('novel_execution','later_retrieval','review')),
 episode_id TEXT NOT NULL REFERENCES study_episodes(id),binding_json TEXT NOT NULL,close_token TEXT,
 status TEXT NOT NULL CHECK(status IN ('reserved','pending','bound','abandoned')));
CREATE UNIQUE INDEX evidence_intent_pending_source ON evidence_intents(source_session) WHERE status IN ('reserved','pending');
CREATE UNIQUE INDEX evidence_intent_pending_target ON evidence_intents(target_session) WHERE status IN ('reserved','pending');
CREATE TABLE attempt_roles(attempt_id TEXT PRIMARY KEY REFERENCES attempts(id),intent_id TEXT UNIQUE REFERENCES evidence_intents(id),
 target_session TEXT NOT NULL REFERENCES exercises(session_id),role TEXT NOT NULL CHECK(role IN ('closed_production','novel_execution','later_retrieval','review')),
 episode_id TEXT NOT NULL REFERENCES study_episodes(id),binding_json TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE review_schedules(id TEXT PRIMARY KEY,target_session TEXT NOT NULL REFERENCES exercises(session_id),
 due_at TEXT NOT NULL,created_at TEXT NOT NULL,evidence_hash TEXT NOT NULL,episode_id TEXT NOT NULL REFERENCES study_episodes(id));
CREATE TABLE review_intent_schedules(intent_id TEXT PRIMARY KEY REFERENCES evidence_intents(id),
 schedule_id TEXT NOT NULL REFERENCES review_schedules(id));
CREATE TABLE review_results(attempt_id TEXT PRIMARY KEY REFERENCES attempts(id),target_session TEXT NOT NULL REFERENCES exercises(session_id),
 role TEXT NOT NULL,result TEXT NOT NULL,eligible INTEGER NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE attempt_assistance(attempt_id TEXT NOT NULL REFERENCES attempts(id),turn_id TEXT NOT NULL,
 hint_level TEXT NOT NULL,PRIMARY KEY(attempt_id,turn_id));
CREATE TABLE evidence_completions(attempt_id TEXT PRIMARY KEY REFERENCES attempts(id),
 episode_id TEXT NOT NULL REFERENCES study_episodes(id),completed_at TEXT NOT NULL);
CREATE TABLE evidence_draft_archive(session_id TEXT NOT NULL REFERENCES exercises(session_id),
 attempt_id TEXT NOT NULL REFERENCES attempts(id),revision INTEGER NOT NULL,
 production TEXT NOT NULL,values_json TEXT NOT NULL,request_id TEXT NOT NULL,body_hash TEXT NOT NULL,
 PRIMARY KEY(session_id,attempt_id,revision));
CREATE TRIGGER evidence_draft_no_update BEFORE UPDATE ON evidence_draft_archive
 BEGIN SELECT RAISE(ABORT,'evidence_draft_immutable'); END;
CREATE TRIGGER evidence_draft_no_delete BEFORE DELETE ON evidence_draft_archive
 BEGIN SELECT RAISE(ABORT,'evidence_draft_immutable'); END;
CREATE TRIGGER schedule_intent_no_update BEFORE UPDATE ON review_intent_schedules
 BEGIN SELECT RAISE(ABORT,'review_schedule_intent_immutable'); END;
CREATE TRIGGER schedule_intent_no_delete BEFORE DELETE ON review_intent_schedules
 BEGIN SELECT RAISE(ABORT,'review_schedule_intent_immutable'); END;
CREATE TRIGGER completion_no_update BEFORE UPDATE ON evidence_completions
 BEGIN SELECT RAISE(ABORT,'evidence_completion_immutable'); END;
CREATE TRIGGER completion_no_delete BEFORE DELETE ON evidence_completions
 BEGIN SELECT RAISE(ABORT,'evidence_completion_immutable'); END;
CREATE TRIGGER assistance_no_update BEFORE UPDATE ON attempt_assistance
 BEGIN SELECT RAISE(ABORT,'attempt_assistance_immutable'); END;
CREATE TRIGGER assistance_no_delete BEFORE DELETE ON attempt_assistance
 BEGIN SELECT RAISE(ABORT,'attempt_assistance_immutable'); END;
CREATE TRIGGER episode_no_update BEFORE UPDATE ON study_episodes
 BEGIN SELECT RAISE(ABORT,'study_episode_immutable'); END;
CREATE TRIGGER episode_no_delete BEFORE DELETE ON study_episodes
 BEGIN SELECT RAISE(ABORT,'study_episode_immutable'); END;
CREATE TRIGGER intent_no_delete BEFORE DELETE ON evidence_intents
 BEGIN SELECT RAISE(ABORT,'evidence_intent_immutable'); END;
CREATE TRIGGER intent_transition BEFORE UPDATE ON evidence_intents
 WHEN OLD.id!=NEW.id OR OLD.target_session!=NEW.target_session OR OLD.source_session!=NEW.source_session
 OR OLD.role!=NEW.role OR OLD.episode_id!=NEW.episode_id OR OLD.binding_json!=NEW.binding_json
 OR OLD.close_token IS NOT NEW.close_token
 OR NOT (OLD.status IN ('reserved','pending') AND NEW.status IN ('bound','abandoned'))
 BEGIN SELECT RAISE(ABORT,'evidence_intent_immutable'); END;
CREATE TRIGGER role_no_update BEFORE UPDATE ON attempt_roles
 BEGIN SELECT RAISE(ABORT,'attempt_role_immutable'); END;
CREATE TRIGGER role_no_delete BEFORE DELETE ON attempt_roles
 BEGIN SELECT RAISE(ABORT,'attempt_role_immutable'); END;
CREATE TRIGGER schedule_no_update BEFORE UPDATE ON review_schedules
 BEGIN SELECT RAISE(ABORT,'review_schedule_immutable'); END;
CREATE TRIGGER schedule_no_delete BEFORE DELETE ON review_schedules
 BEGIN SELECT RAISE(ABORT,'review_schedule_immutable'); END;
CREATE TRIGGER review_result_no_update BEFORE UPDATE ON review_results
 BEGIN SELECT RAISE(ABORT,'review_result_immutable'); END;
CREATE TRIGGER review_result_no_delete BEFORE DELETE ON review_results
 BEGIN SELECT RAISE(ABORT,'review_result_immutable'); END;
CREATE TRIGGER grounding_draft_no_update BEFORE UPDATE ON grounding_drafts
 BEGIN SELECT RAISE(ABORT,'grounding_draft_immutable'); END;
CREATE TRIGGER grounding_draft_no_delete BEFORE DELETE ON grounding_drafts
 BEGIN SELECT RAISE(ABORT,'grounding_draft_immutable'); END;
CREATE TRIGGER grounding_approval_no_update BEFORE UPDATE ON grounding_approvals
 BEGIN SELECT RAISE(ABORT,'grounding_approval_immutable'); END;
CREATE TRIGGER grounding_approval_no_delete BEFORE DELETE ON grounding_approvals
 BEGIN SELECT RAISE(ABORT,'grounding_approval_immutable'); END;
CREATE TRIGGER grounding_closure_no_delete BEFORE DELETE ON grounding_closures
 BEGIN SELECT RAISE(ABORT,'grounding_closure_immutable'); END;
CREATE TRIGGER grounding_closure_monotonic BEFORE UPDATE ON grounding_closures
 WHEN OLD.verified=1 OR NEW.hash!=OLD.hash
 BEGIN SELECT RAISE(ABORT,'grounding_closure_immutable'); END;
CREATE TRIGGER learning_extension_no_update BEFORE UPDATE ON learning_extension
 BEGIN SELECT RAISE(ABORT,'learning_extension_immutable'); END;
CREATE TRIGGER learning_extension_no_delete BEFORE DELETE ON learning_extension
 BEGIN SELECT RAISE(ABORT,'learning_extension_immutable'); END;
CREATE TRIGGER source_page_no_update BEFORE UPDATE ON source_pages
 BEGIN SELECT RAISE(ABORT,'source_page_immutable'); END;
CREATE TRIGGER source_page_no_delete BEFORE DELETE ON source_pages
 BEGIN SELECT RAISE(ABORT,'source_page_immutable'); END;
CREATE TRIGGER source_span_no_update BEFORE UPDATE ON source_spans
 BEGIN SELECT RAISE(ABORT,'source_span_immutable'); END;
CREATE TRIGGER source_span_no_delete BEFORE DELETE ON source_spans
 BEGIN SELECT RAISE(ABORT,'source_span_immutable'); END;
CREATE TRIGGER source_location_no_update BEFORE UPDATE ON source_locations
 BEGIN SELECT RAISE(ABORT,'source_location_immutable'); END;
CREATE TRIGGER source_location_no_delete BEFORE DELETE ON source_locations
 BEGIN SELECT RAISE(ABORT,'source_location_immutable'); END;
CREATE TRIGGER source_access_no_update BEFORE UPDATE ON source_access_log
 BEGIN SELECT RAISE(ABORT,'source_access_immutable'); END;
CREATE TRIGGER source_access_no_delete BEFORE DELETE ON source_access_log
 BEGIN SELECT RAISE(ABORT,'source_access_immutable'); END;
CREATE TRIGGER source_delivery_no_update BEFORE UPDATE ON source_delivery_exposures
 BEGIN SELECT RAISE(ABORT,'source_delivery_exposure_immutable'); END;
CREATE TRIGGER source_delivery_no_delete BEFORE DELETE ON source_delivery_exposures
 BEGIN SELECT RAISE(ABORT,'source_delivery_exposure_immutable'); END;
"""


def checkpoint(stage):
    """Offline fault-injection seam, never controlled by model/browser input."""


def schema_hash():
    return hashlib.sha256(SCHEMA.encode()).hexdigest()


def _historical_delivery_scopes(db):
    """Derive conservative scopes without rewriting any old exposure record.

    Page zero explicitly means an unknown page within that document, not a
    claim that a particular page was seen. The old logical restrictions remain.
    """
    from learning_os.harness.contracts import strict_json
    from learning_os.ingestion.pdf import PDF_SHA
    for row in db.execute('''SELECT e.id,e.kind,p.source_hash,p.manifest_json FROM answer_exposures e
        JOIN exercise_packages p ON p.hash=e.package_hash WHERE e.kind IN ('answer_page','worked_solution')'''):
        value=strict_json(row['manifest_json'])
        known=(row['source_hash']==PDF_SHA and value.get('domain')=='integer_addition_v1')
        page=value['locator']['pdf_page'] if known else 0
        start,end=(value['private_solution_span'] if known and row['kind']=='worked_solution' else (0,-1))
        db.execute('INSERT INTO source_delivery_exposures VALUES(?,?,?,?,?)',
                   (row['id'],row['source_hash'],page,start,end))


def validate_learning_schema(db):
    from learning_os.ingestion.storage import validate_catalog_schema
    if [r[0] for r in db.execute('SELECT version FROM metadata')]!=[5]:
        raise RuntimeError('learning_schema_version_invalid')
    validate_catalog_schema(db)
    if [tuple(r) for r in db.execute('SELECT * FROM learning_extension')]!=[(1,1,schema_hash())]:
        raise RuntimeError('learning_schema_marker_invalid')


def upgrade_learning(store):
    from learning_os.ingestion.storage import validate_catalog_schema,_install
    from learning_os.harness.exercise_catalog import validate_catalog
    with store.lock:
        db=store.db
        if db.in_transaction:raise RuntimeError('learning_migration_transaction_active')
        versions=[r[0] for r in db.execute('SELECT version FROM metadata')]
        if versions==[5]:
            validate_learning_schema(db);validate_catalog(store);return
        if versions!=[4]:raise RuntimeError('learning_migration_requires_v4')
        if db.execute('PRAGMA foreign_keys').fetchone()[0]!=1:
            raise RuntimeError('learning_foreign_keys_required')
        db.execute('BEGIN IMMEDIATE')
        try:
            validate_catalog_schema(db);validate_catalog(store);checkpoint('validated')
            _install(db,SCHEMA);checkpoint('tables')
            _historical_delivery_scopes(db);checkpoint('exposures')
            db.execute('INSERT INTO learning_extension VALUES(1,1,?)',(schema_hash(),));checkpoint('marker')
            db.execute('UPDATE metadata SET version=5')
            validate_learning_schema(db);validate_catalog(store);checkpoint('version')
            db.commit()
        except BaseException:
            db.rollback();raise
