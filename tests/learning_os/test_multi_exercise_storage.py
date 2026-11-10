"""Opt-in v4 migration on temporary databases; no real learner/profile writes."""
import hashlib
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.harness.policy import Harness
from learning_os.harness.contracts import ponder_target
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.harness.store import Store
from learning_os.ingestion.storage import upgrade, upgrade_catalog
from learning_os.harness.exercise_catalog import entries, binding, bind_session, exposure_kinds
from learning_os.ingestion.catalog import import_document,private_view,approve,close_review,expose,exposed,package
from learning_os.ingestion.pdf import extract,read_source
from tests.learning_os.test_ingestion import SOURCE


def rows(db):
    return {r[0]:[tuple(v) for v in db.execute('SELECT * FROM "'+r[0]+'" ORDER BY rowid')]
            for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}


def row_digest(value):
    # On a failure report only hashes, never private page text or learner rows.
    return hashlib.sha256(repr(value).encode()).hexdigest()


class CatalogMigrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.metadata=extract(read_source(SOURCE))  # local extraction, never a Git fixture

    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)/'core.db'
        self.h=Harness(self.path);self.addCleanup(lambda:self.h.close())
        self.identity=import_document(self.h._store,self.metadata,b'\x89PNG\r\n\x1a\nSYNTHETIC_PREVIEW')

    def approved(self):
        private_view(self.h._store,self.identity,'answer_page','review')
        approve(self.h._store,self.identity,self.identity)
        close_review(self.h._store,self.identity,_ClosureProof('review-to-reading'))

    def progress(self):
        self.approved();self.h.begin_complete('existing-p');self.h.begin_imported('existing-a',self.identity)
        for session in ['existing-p','existing-a']:
            token=self.h.revoke_source(session,'close-'+session)
            self.h.start_closed(session,'close-'+session,_ClosureProof(token))
            self.h.save_draft(session,'draft-'+session,{'revision':0,'production':'SYNTHETIC saved work','values':{}})
        self.h.submit('existing-p','partial',json.dumps({'production':'d = pending','values':{}}))

    def test_opt_in_and_no_activation(self):
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)
        upgrade_catalog(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],4)
        self.assertTrue(all(not e['activation_permitted'] for e in entries(self.h._store)))
        self.assertEqual(self.h.attempts('missing'),[])

    def test_all_historical_rows_preserved_and_sessions_bound(self):
        self.progress();before=rows(self.h._store.db)
        upgrade_catalog(self.h._store)
        after=rows(self.h._store.db)
        for table,original in before.items():
            if table=='metadata':continue
            if table=='exercise_packages':
                self.assertEqual(row_digest([v[:6] for v in after[table]]),row_digest(original))
            else:self.assertEqual(row_digest(after[table]),row_digest(original),table)
        for session,logical,domain in [('existing-p','ponder-item-1','crystallography_v1'),
                                      ('existing-a','kiselev-p25-addition','integer_addition_v1')]:
            b=binding(self.h._store,session)
            self.assertEqual((b['logical_id'],b['domain_id'],b['domain_version']),(logical,domain,1))
            self.assertEqual(len(b['domain_hash']),64)
        self.assertEqual(self.h._store.db.execute('PRAGMA foreign_key_check').fetchall(),[])

    def test_restart_and_duplicate_migration_do_not_create_attempts(self):
        self.progress();upgrade_catalog(self.h._store);before=rows(self.h._store.db)
        upgrade_catalog(self.h._store);upgrade(self.h._store)
        self.h.close();self.h=Harness(self.path)
        upgrade_catalog(self.h._store)
        self.assertEqual(row_digest(rows(self.h._store.db)),row_digest(before))
        self.assertEqual(binding(self.h._store,'existing-a')['package_hash'],self.identity)

    def test_every_checkpoint_rolls_back_schema_records_and_foreign_keys(self):
        self.progress();before=rows(self.h._store.db)
        schema=[tuple(r) for r in self.h._store.db.execute('SELECT type,name,sql FROM sqlite_master ORDER BY name')]
        for stage in ['validated','packages','catalog','bindings','exposures','version']:
            def fail(current):
                if current==stage:raise RuntimeError('SYNTHETIC interrupted migration')
            with self.subTest(stage=stage),patch('learning_os.ingestion.storage.catalog_checkpoint',side_effect=fail):
                with self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
            self.assertEqual(row_digest(rows(self.h._store.db)),row_digest(before))
            self.assertEqual([tuple(r) for r in self.h._store.db.execute('SELECT type,name,sql FROM sqlite_master ORDER BY name')],schema)
            self.assertEqual(self.h._store.db.execute('PRAGMA foreign_keys').fetchone()[0],1)
        upgrade_catalog(self.h._store)

    def test_missing_legacy_trigger_is_rejected_without_repair(self):
        self.h._store.db.execute('DROP TRIGGER exposure_no_delete')
        before=rows(self.h._store.db)
        with self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
        self.assertEqual(row_digest(rows(self.h._store.db)),row_digest(before))

    def test_corrupted_legacy_schema_is_rejected(self):
        self.h._store.db.execute('ALTER TABLE drafts ADD COLUMN unsafe TEXT')
        with self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)

    def test_incompatible_versions_and_counterfeit_v4_fail_closed(self):
        for version in [0,2,4,5]:
            self.h._store.db.execute('UPDATE metadata SET version=?',(version,))
            with self.subTest(version=version),self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
        self.h._store.db.execute('UPDATE metadata SET version=4')
        with self.assertRaises(RuntimeError):Store(self.path)

    def test_v4_corruption_is_rejected_on_reopen(self):
        upgrade_catalog(self.h._store)
        self.h._store.db.execute('DROP TRIGGER catalog_binding_no_update')
        with self.assertRaises(RuntimeError):Store(self.path)

    def test_corrupted_package_or_session_binding_rolls_back(self):
        self.progress()
        self.h._store.db.execute("UPDATE session_details SET package_hash='forged' WHERE session_id='existing-a'")
        before=rows(self.h._store.db)
        with self.assertRaises(ValueError):upgrade_catalog(self.h._store)
        self.assertEqual(row_digest(rows(self.h._store.db)),row_digest(before))

    def test_domain_target_change_cannot_inherit_catalog_authority(self):
        self.progress()
        original=self.h._store.db.execute("SELECT target_json FROM exercises WHERE session_id='existing-a'").fetchone()[0]
        altered=json.loads(original);altered['required_slots']=[]
        self.h._store.db.execute("UPDATE exercises SET target_json=? WHERE session_id='existing-a'",(json.dumps(altered),))
        with self.assertRaises(ValueError):upgrade_catalog(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)

    def test_catalog_and_bindings_are_immutable_and_no_new_exercises(self):
        self.progress();upgrade_catalog(self.h._store)
        before=rows(self.h._store.db)
        for sql in ["UPDATE exercise_catalog SET domain_version=9",'DELETE FROM exercise_catalog',
                    "UPDATE catalog_bindings SET logical_id='forged'",'DELETE FROM catalog_bindings',
                    "UPDATE exercise_packages SET exercise_key='forged'"]:
            with self.subTest(sql=sql),self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute(sql)
        self.assertEqual(row_digest(rows(self.h._store.db)),row_digest(before))
        self.assertEqual({e['logical_id'] for e in entries(self.h._store)}, {'ponder-item-1','kiselev-p25-addition'})

    def test_binding_replay_conflict_and_unapproved_source(self):
        self.progress();upgrade_catalog(self.h._store)
        b=binding(self.h._store,'existing-p');bind_session(self.h._store,'existing-p',b['catalog_id'])
        arith=binding(self.h._store,'existing-a')
        with self.assertRaises(ValueError):bind_session(self.h._store,'existing-p',arith['catalog_id'])
        self.h._store.db.execute('UPDATE exercise_packages SET revoked=1')
        with self.assertRaises(ValueError):binding(self.h._store,'existing-a')

    def test_pending_approval_never_becomes_available(self):
        upgrade_catalog(self.h._store)
        e=next(e for e in entries(self.h._store) if e['logical_id']=='kiselev-p25-addition')
        self.assertFalse(e['source_authorized']);self.assertFalse(e['activation_permitted'])
        self.assertEqual(self.h._store.db.execute('SELECT approved FROM exercise_packages').fetchone()[0],0)

    def test_approved_manifest_and_private_content_not_in_catalog(self):
        self.approved();upgrade_catalog(self.h._store)
        serialized=json.dumps(entries(self.h._store),ensure_ascii=False)
        value=package(self.h._store,self.identity)
        for private in [value['statement'],value['translation'],value['hint_H1'],'private_solution_span','preview_sha256','total_matches']:
            self.assertNotIn(private,serialized)
        self.assertEqual(self.h._store.db.execute('SELECT manifest_hash FROM package_reviews').fetchone()[0],self.identity)

    def test_exposure_scope_preserves_legacy_restrictions_and_new_exposure_is_local(self):
        self.approved();upgrade_catalog(self.h._store)
        self.assertTrue(exposed(self.h._store,self.identity))
        self.assertEqual(exposure_kinds(self.h._store,'ponder-item-1'),[])
        self.assertEqual(exposure_kinds(self.h._store,'kiselev-p25-addition'),['answer_page'])
        expose(self.h._store,self.identity,'worked_solution','new-solution')
        self.assertEqual(exposure_kinds(self.h._store,'kiselev-p25-addition'),['answer_page','worked_solution'])
        self.assertEqual(exposure_kinds(self.h._store,'ponder-item-1'),[])

    def test_unattributed_historical_exposure_remains_conservative(self):
        # A synthetic, unavailable package tests the old global hold without
        # introducing an exercise or copying any purchased source text.
        db=self.h._store.db
        data={'unsupported':'SYNTHETIC legacy version'};identity=hashlib.sha256(json.dumps(data,sort_keys=True).encode()).hexdigest()
        db.execute('INSERT INTO exercise_packages VALUES(?,?,?,?,0,0)',(identity,self.metadata['source_sha256'],99,json.dumps(data,sort_keys=True)))
        db.execute("INSERT INTO answer_exposures(package_hash,kind,request_id) VALUES(?,'answer_page','legacy-unknown')",(identity,))
        self.assertTrue(exposed(self.h._store,self.identity))
        upgrade_catalog(self.h._store)
        self.assertTrue(exposed(self.h._store,self.identity))
        self.assertEqual(exposure_kinds(self.h._store,'kiselev-p25-addition'),['answer_page'])
        self.assertEqual(exposure_kinds(self.h._store,'ponder-item-1'),[])

    def test_new_unrelated_exposure_does_not_contaminate_kiselev(self):
        upgrade_catalog(self.h._store);db=self.h._store.db
        db.execute('INSERT INTO exercise_packages(hash,source_hash,version,manifest_json,exercise_key) VALUES(?,?,?,?,?)',
                   ('synthetic-unavailable',self.metadata['source_sha256'],99,'{}','quarantine:unrelated'))
        db.execute("INSERT INTO answer_exposures(package_hash,kind,request_id) VALUES('synthetic-unavailable','answer_page','new-unrelated')")
        self.assertFalse(exposed(self.h._store,self.identity))
        self.assertEqual(exposure_kinds(self.h._store,'kiselev-p25-addition'),[])

    def test_exposure_scopes_are_append_only_and_missing_scope_denies_open(self):
        self.approved();upgrade_catalog(self.h._store)
        for sql in ['DELETE FROM answer_exposure_scopes',"UPDATE answer_exposure_scopes SET logical_id='forged'"]:
            with self.assertRaises(sqlite3.IntegrityError):self.h._store.db.execute(sql)
        self.h._store.db.execute('DROP TRIGGER exposure_scope_after_insert')
        with self.assertRaises(RuntimeError):Store(self.path)

    def test_v4_surface_cannot_activate_before_later_certification(self):
        from learning_os.surface.session import SurfaceSession
        upgrade_catalog(self.h._store)
        with self.assertRaisesRegex(ValueError,'catalog_surface_uncertified'):
            SurfaceSession(self.path,Path(self.temp.name)/'surface.db',None,complete=True)
        self.assertFalse((Path(self.temp.name)/'surface.db').exists())

    def test_unrelated_financial_file_is_never_opened_or_modified(self):
        financial=Path(self.temp.name)/'unrelated-financial.sqlite3'
        financial.write_bytes(b'SYNTHETIC immutable journal sentinel')
        before=hashlib.sha256(financial.read_bytes()).hexdigest()
        upgrade_catalog(self.h._store)
        self.assertEqual(hashlib.sha256(financial.read_bytes()).hexdigest(),before)

    def test_process_crash_recovers_the_original_database(self):
        import subprocess
        import sys
        from learning_os.surface.session import isolated_env
        self.progress();before=row_digest(rows(self.h._store.db));self.h.close()
        for stage in ['packages','version']:
            code='''import sys,os
from learning_os.harness.policy import Harness
from learning_os.ingestion import storage
h=Harness(sys.argv[1])
def crash(stage):
    if stage==sys.argv[2]:os._exit(77)
storage.catalog_checkpoint=crash
storage.upgrade_catalog(h._store)
'''
            result=subprocess.run([sys.executable,'-B','-X','utf8','-c',code,str(self.path),stage],
                capture_output=True,text=True,timeout=15,env=isolated_env(self.temp.name))
            self.assertEqual(result.returncode,77)  # no raw child output in assertion
            self.h=Harness(self.path)
            self.assertEqual(row_digest(rows(self.h._store.db)),before)
            self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)
            self.assertEqual(self.h._store.db.execute('PRAGMA foreign_key_check').fetchall(),[])
            self.h.close()
        self.h=Harness(self.path);upgrade_catalog(self.h._store)

    def test_commit_failure_rolls_back(self):
        self.progress();before=row_digest(rows(self.h._store.db));self.h.close()
        class FailingCommit(sqlite3.Connection):
            def commit(self):raise RuntimeError('SYNTHETIC commit failure')
        db=sqlite3.connect(self.path,isolation_level=None,factory=FailingCommit)
        db.row_factory=sqlite3.Row;db.execute('PRAGMA foreign_keys=ON')
        self.h._store.db=db
        with self.assertRaisesRegex(RuntimeError,'SYNTHETIC commit failure'):upgrade_catalog(self.h._store)
        self.assertEqual(row_digest(rows(db)),before)
        self.assertFalse(db.in_transaction)
        self.assertEqual(db.execute('PRAGMA foreign_keys').fetchone()[0],1)

    def test_nested_transaction_and_disabled_foreign_keys_are_refused(self):
        self.h._store.db.execute('BEGIN IMMEDIATE')
        with self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
        self.assertTrue(self.h._store.db.in_transaction)
        self.h._store.db.rollback()
        self.h._store.db.execute('PRAGMA foreign_keys=OFF')
        with self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
        self.h._store.db.execute('PRAGMA foreign_keys=ON')

    def test_migration_never_invents_a_source_closure_proof(self):
        self.approved();self.h.begin_imported('reading',self.identity)
        token=self.h.revoke_source('reading','close')
        upgrade_catalog(self.h._store)
        self.assertEqual(self.h.state('reading')['phase'],'Input')
        with self.assertRaises(ValueError):self.h.start_closed('reading','close',None)
        with self.assertRaises(ValueError):self.h.source_view('reading')
        self.assertEqual(self.h.attempts('reading'),[])
        self.h.start_closed('reading','close',_ClosureProof(token))
        self.assertEqual(self.h.state('reading')['phase'],'ClosedAttempt')

    def test_existing_assistance_and_mastery_guards_remain_after_migration(self):
        from learning_os.domains.arithmetic import H1
        self.progress()
        self.h.submit('existing-a','bad',json.dumps({'production':'5+7+2=13','values':{'total_matches':13}}))
        turn={'phase':'Diagnose','action_kind':'hint','instruction':H1,
              'hint_level':'H1','source_visibility':'hidden','diagnosis':'sem_execucao'}
        self.h.propose('existing-a','hint',turn)
        self.h.propose('existing-a','retry',{**turn,'phase':'Intervene','action_kind':'retry',
            'instruction':self.h.canonical('existing-a','retry')})
        before=rows(self.h._store.db)
        upgrade_catalog(self.h._store)
        for table in ['attempts','accepted_turns','submissions','slots','drafts']:
            self.assertEqual(row_digest(rows(self.h._store.db)[table]),row_digest(before[table]),table)
        result=self.h.submit('existing-a','correct',json.dumps({'production':'5+7+2=14','values':{'total_matches':14}}))
        self.assertEqual(result['kind'],'retry');self.assertFalse(result['eligible'])
        self.assertFalse(result['unaided']);self.assertTrue(self.h.answer_exposed('existing-a'))
        summary=self.h.complete_summary('existing-a')
        self.assertEqual(summary['result'],'assisted_correction')
        self.assertEqual(summary['exposure_kinds'],['answer_page'])
        self.assertEqual(self.h.state('existing-a')['slots'],{})
        self.assertFalse(self.h.state('existing-p')['mastered'])

    def test_legacy_source_free_ponder_identity_is_retained(self):
        self.h.begin(ponder_target(),'old-id')
        a=self.h.submit('old-id','partial',json.dumps({'production':'d = pending','values':{}}))
        upgrade_catalog(self.h._store)
        self.assertEqual(binding(self.h._store,'old-id')['logical_id'],'ponder-item-1')
        self.assertEqual(self.h.state('old-id')['current_attempt'],a['id'])
        self.assertIsNone(self.h._store.db.execute('SELECT 1 FROM session_details WHERE session_id=?',('old-id',)).fetchone())

    def test_new_session_creation_is_disabled_until_integration(self):
        self.approved();upgrade_catalog(self.h._store)
        for operation in [lambda:self.h.begin(ponder_target(),'new'),lambda:self.h.begin_complete('new'),
                          lambda:self.h.begin_imported('new',self.identity)]:
            with self.assertRaises(ValueError):operation()
        self.assertEqual(self.h._store.db.execute('SELECT COUNT(*) FROM exercises').fetchone()[0],0)

    def test_old_acceptance_permit_cannot_activate_a_v4_surface(self):
        from types import SimpleNamespace
        from learning_os.surface.server import LocalSurface,_AcceptancePermit
        upgrade_catalog(self.h._store)
        with self.assertRaisesRegex(RuntimeError,'catalog_surface_uncertified'):
            LocalSurface(SimpleNamespace(harness=self.h),_AcceptancePermit())

    def test_package_uniqueness_is_per_exercise_and_version(self):
        upgrade_catalog(self.h._store)
        value={'unsupported':'SYNTHETIC unavailable record'}
        identity=hashlib.sha256(json.dumps(value,sort_keys=True).encode()).hexdigest()
        self.h._store.db.execute('INSERT INTO exercise_packages(hash,source_hash,version,manifest_json,exercise_key) VALUES(?,?,?,?,?)',
            (identity,self.metadata['source_sha256'],1,json.dumps(value,sort_keys=True),'quarantine:'+identity))
        self.assertEqual(len(entries(self.h._store)),2)  # not a third approved exercise
        with self.assertRaises(sqlite3.IntegrityError):
            self.h._store.db.execute('INSERT INTO exercise_packages(hash,source_hash,version,manifest_json,exercise_key) VALUES(?,?,?,?,?)',
                ('duplicate',self.metadata['source_sha256'],1,'{}','quarantine:'+identity))

    def test_same_exercise_versions_keep_prior_answer_exposure(self):
        self.approved()
        value=json.loads(self.h._store.db.execute('SELECT manifest_json FROM exercise_packages WHERE hash=?',(self.identity,)).fetchone()[0])
        value['version']=2
        from learning_os.ingestion.catalog import digest
        identity=digest(value)
        self.h._store.db.execute('INSERT INTO exercise_packages VALUES(?,?,?,?,0,0)',
            (identity,self.metadata['source_sha256'],2,json.dumps(value,sort_keys=True,ensure_ascii=False)))
        upgrade_catalog(self.h._store)
        self.assertTrue(exposed(self.h._store,self.identity));self.assertTrue(exposed(self.h._store,identity))
        entry=next(e for e in entries(self.h._store) if e['package_hash']==identity)
        self.assertFalse(entry['source_authorized'])

    def test_missing_binding_or_misowned_attempt_cannot_be_certified(self):
        self.progress()
        wrong=self.h.state('existing-a')['current_attempt']
        self.h._store.db.execute("UPDATE exercises SET current_attempt=? WHERE session_id='existing-p'",(wrong,))
        with self.assertRaises(ValueError):upgrade_catalog(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)

    def test_unknown_table_is_not_a_supported_schema(self):
        self.h._store.db.execute('CREATE TABLE unknown_unsafe_table(value TEXT)')
        with self.assertRaises(RuntimeError):upgrade_catalog(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)

    def test_missing_foreign_key_is_rejected_even_when_rows_are_valid(self):
        db=self.h._store.db
        db.execute('DROP TABLE session_packages')
        db.execute('CREATE TABLE session_packages(session_id TEXT PRIMARY KEY,package_hash TEXT NOT NULL)')
        with self.assertRaisesRegex(RuntimeError,'catalog_schema_corrupted'):upgrade_catalog(self.h._store)
        self.assertEqual(db.execute('SELECT version FROM metadata').fetchone()[0],3)

    def test_financial_schema_cannot_be_migrated_as_a_learner_database(self):
        path=Path(self.temp.name)/'SYNTHETIC-financial.db'
        with sqlite3.connect(path) as db:
            db.execute('CREATE TABLE metadata(version INTEGER NOT NULL)');db.execute('INSERT INTO metadata VALUES(3)')
            db.execute('CREATE TABLE kimi_reservations(id TEXT PRIMARY KEY,status TEXT)')
            db.execute("INSERT INTO kimi_reservations VALUES('synthetic','unresolved')")
        db.close()
        before=hashlib.sha256(path.read_bytes()).hexdigest();store=Store(path)
        try:
            with self.assertRaisesRegex(RuntimeError,'catalog_schema_corrupted'):upgrade_catalog(store)
        finally:store.close()
        self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(),before)

    def test_corrupted_source_cannot_be_migrated_into_authority(self):
        self.h._store.db.execute("UPDATE source_documents SET page_text='SYNTHETIC corrupted source'")
        with self.assertRaises(ValueError):upgrade_catalog(self.h._store)
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],3)

    def test_changed_domain_fingerprint_is_not_silently_rebound(self):
        upgrade_catalog(self.h._store)
        from unittest.mock import PropertyMock
        with patch('learning_os.domains.packs.RegisteredPack.contract_hash',new_callable=PropertyMock,return_value='f'*64):
            with self.assertRaises(ValueError):entries(self.h._store)
            with self.assertRaises(ValueError):Store(self.path)

    def test_revoked_package_and_its_history_are_preserved_unavailable(self):
        self.progress();self.h._store.db.execute('UPDATE exercise_packages SET revoked=1')
        before=row_digest(rows(self.h._store.db)['answer_exposures'])
        upgrade_catalog(self.h._store)
        self.assertEqual(row_digest(rows(self.h._store.db)['answer_exposures']),before)
        self.assertEqual(self.h._store.db.execute('SELECT revoked FROM exercise_packages').fetchone()[0],1)
        e=next(e for e in entries(self.h._store) if e['logical_id']=='kiselev-p25-addition')
        self.assertFalse(e['source_authorized'])
        with self.assertRaises(ValueError):binding(self.h._store,'existing-a')

    def test_source_version_and_binding_are_never_selected_from_model_fields(self):
        self.progress();upgrade_catalog(self.h._store)
        ref=binding(self.h._store,'existing-a')['catalog_id']
        for identity in ['forged',{'catalog_id':ref,'domain_id':'python'},None]:
            with self.assertRaises(ValueError):
                bind_session(self.h._store,'existing-a',identity)
        self.assertEqual(binding(self.h._store,'existing-a')['catalog_id'],ref)

    def test_package_row_identity_is_preserved_by_rebuild(self):
        self.h._store.db.execute('UPDATE exercise_packages SET rowid=51 WHERE hash=?',(self.identity,))
        before=[tuple(r) for r in self.h._store.db.execute('SELECT rowid,hash FROM exercise_packages ORDER BY rowid')]
        upgrade_catalog(self.h._store)
        after=[tuple(r) for r in self.h._store.db.execute('SELECT rowid,hash FROM exercise_packages ORDER BY rowid')]
        self.assertEqual(after,before)


if __name__=='__main__':unittest.main()
