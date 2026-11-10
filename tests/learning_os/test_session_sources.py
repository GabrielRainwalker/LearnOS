"""Source authorization and transactional schema evolution, without providers."""
import copy
import hashlib
import json
import sqlite3
import tempfile
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from learning_os.harness.store import Store


class SourceTests(unittest.TestCase):
    def package(self, **kwargs):
        from learning_os.harness.evidence import load_package
        return load_package(**kwargs)

    def test_only_exact_approved_formula_spans(self):
        package = self.package()
        self.assertEqual([e['verbatim'] for e in package['evidence']],
                         ['nλ = 2d·sinθ', 'dhkl = a/√(h²+k²+l²)'])
        self.assertEqual(package['source']['role'], 'exercise')
        self.assertEqual(package['support_status'], 'single_source')
        for value in ('43.36', '43,36', '21,68', '0,2087', 'fluente', '2 ×'):
            self.assertNotIn(value, json.dumps(package, ensure_ascii=False))

    def test_all_claim_links_have_verbatim_anchors(self):
        p = self.package()
        evidence = {e['id']: e for e in p['evidence']}
        for link in p['links']:
            self.assertIn(link['anchor'], evidence[link['evidence_id']]['verbatim'])
            self.assertEqual(link['equivalence'], 'unverified')

    def test_package_identity_is_stable_and_not_mutable_global_state(self):
        p = self.package()
        identity = p['package_hash']
        p['evidence'][0]['verbatim'] = 'unsafe'
        self.assertEqual(self.package()['package_hash'], identity)
        self.assertNotEqual(self.package()['evidence'][0]['verbatim'], 'unsafe')

    def test_changed_source_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder)/'ponder.txt'
            source.write_text('invented formula', encoding='utf-8')
            with self.assertRaises(ValueError): self.package(source=source)

    def test_missing_source_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaises(ValueError): self.package(source=Path(folder)/'missing')

    def test_widened_locator_or_extra_fields_rejected(self):
        from learning_os.harness.evidence import MANIFEST
        original = json.loads(MANIFEST.read_text(encoding='utf-8'))
        for mutate in (lambda m: m['spans'][0].update(end=1200),
                       lambda m: m.update(gold='unsafe'),
                       lambda m: m.update(support_status='common')):
            with tempfile.TemporaryDirectory() as folder:
                m = copy.deepcopy(original)
                mutate(m)
                path = Path(folder)/'manifest.json'
                path.write_text(json.dumps(m), encoding='utf-8')
                with self.assertRaises(ValueError): self.package(manifest=path)


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)/'core.db'

    def tearDown(self): self.temp.cleanup()

    def legacy(self):
        from learning_os.harness.store import SCHEMA_V1
        db = sqlite3.connect(self.path)
        try:
            db.executescript(SCHEMA_V1)
            db.execute("INSERT INTO exercises VALUES('s','t','i','{}','Intervene','H2','hidden','s:1',0)")
            db.execute("INSERT INTO attempts VALUES('s:1','s',NULL,'initial','incorrect','d = learner','{}','none','hidden','{}','sem_execucao',1,0)")
            db.execute("INSERT INTO submissions VALUES('s','r','{}','s:1','{}')")
            db.execute("INSERT INTO accepted_turns VALUES('s','h','canonical','hint')")
            db.commit()
        finally: db.close()

    def rows(self):
        db = sqlite3.connect(self.path)
        try:
            return {t: db.execute('SELECT * FROM '+t).fetchall() for t in
                    ('exercises','attempts','submissions','slots','accepted_turns','violations')}
        finally: db.close()

    def test_fresh_database_is_version_two(self):
        store = Store(self.path)
        try:
            self.assertEqual(store.db.execute('SELECT version FROM metadata').fetchall()[0][0], 2)
            self.assertEqual(store.db.execute('PRAGMA foreign_keys').fetchone()[0], 1)
        finally: store.close()

    def test_migration_preserves_every_learning_row(self):
        self.legacy()
        before = self.rows()
        store = Store(self.path)
        try:
            self.assertEqual(store.db.execute('PRAGMA foreign_key_check').fetchall(), [])
            self.assertEqual(store.db.execute('SELECT version FROM metadata').fetchone()[0], 2)
        finally: store.close()
        self.assertEqual(self.rows(), before)

    def test_restart_and_duplicate_migration_are_idempotent(self):
        self.legacy()
        store = Store(self.path); store.close()
        before = self.rows()
        store = Store(self.path); store.close()
        self.assertEqual(self.rows(), before)

    def test_interrupted_migration_rolls_back_schema_and_data(self):
        self.legacy()
        before = self.rows()
        from learning_os.harness import store as module
        for checkpoint in ('copied', 'replaced', 'extended'):
            with self.subTest(checkpoint=checkpoint):
                def fail(stage):
                    if stage == checkpoint: raise RuntimeError('injected_migration_interruption')
                with patch.object(module, '_migration_checkpoint', side_effect=fail):
                    with self.assertRaises(RuntimeError): Store(self.path)
                self.assertEqual(self.rows(), before)
                db = sqlite3.connect(self.path)
                try:
                    self.assertEqual(db.execute('SELECT version FROM metadata').fetchall(), [(1,)])
                    self.assertNotIn('session_details', {r[0] for r in db.execute('SELECT name FROM sqlite_master')})
                finally: db.close()
        store = Store(self.path); store.close()

    def test_unsupported_version_is_untouched(self):
        db = sqlite3.connect(self.path)
        db.executescript('CREATE TABLE metadata(version); INSERT INTO metadata VALUES(999);')
        db.close()
        before = hashlib.sha256(self.path.read_bytes()).hexdigest()
        with self.assertRaises(RuntimeError): Store(self.path)
        self.assertEqual(hashlib.sha256(self.path.read_bytes()).hexdigest(), before)

    def test_abrupt_process_death_recovers_uncommitted_migration(self):
        self.legacy();before=self.rows()
        code="import os,sys; from learning_os.harness import store; store._migration_checkpoint=lambda stage: os._exit(17) if stage=='replaced' else None; store.Store(sys.argv[1])"
        child=subprocess.run([sys.executable,'-B','-c',code,str(self.path)],capture_output=True,timeout=15)
        self.assertEqual(child.returncode,17)
        self.assertEqual(self.rows(),before)
        db=sqlite3.connect(self.path)
        try:self.assertEqual(db.execute('SELECT version FROM metadata').fetchall(),[(1,)])
        finally:db.close()
        store=Store(self.path);store.close()
        self.assertEqual(self.rows(),before)

    def test_source_visible_only_during_input(self):
        store = Store(self.path)
        try:
            for phase, visibility, allowed in [('Input','visible',True),('ClosedAttempt','hidden',True),
                                               ('ClosedAttempt','visible',False),('Diagnose','visible',False)]:
                if allowed:
                    with store.transaction() as db:
                        db.execute('INSERT INTO exercises VALUES(?,?,?,?,?,?,?,?,?)',
                                   (phase,phase,phase,'{}',phase,'none',visibility,None,0))
                else:
                    with self.assertRaises(sqlite3.IntegrityError), store.transaction() as db:
                        db.execute('INSERT INTO exercises VALUES(?,?,?,?,?,?,?,?,?)',
                                   (phase+'bad',phase+'bad',phase+'bad','{}',phase,'none',visibility,None,0))
        finally: store.close()

