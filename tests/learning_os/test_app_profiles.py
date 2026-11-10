"""Explicit new application profiles never adopt or migrate existing state."""
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from learning_os.app.profiles import propose_profile, create_profile, open_profile, ProfileError


class AppProfileTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-app-profiles-test-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / '.learning-os-app-state'
        self.proposal = propose_profile(self.root, 'Estudo pessoal')

    def create(self):
        return create_profile(self.proposal, self.proposal.confirmation)

    def test_requires_exact_explicit_new_profile_confirmation(self):
        with self.assertRaises(ProfileError): create_profile(self.proposal, '')
        self.assertFalse(self.root.exists())
        folder = self.create()
        self.assertEqual(open_profile(folder), folder)
        with closing(sqlite3.connect(folder/'learning-os.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT version FROM metadata').fetchone()[0], 4)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM attempts').fetchone()[0], 0)
        self.assertFalse((folder/'surface.sqlite3').exists())

    def test_duplicate_creation_cannot_overwrite_progress(self):
        folder = self.create()
        before = (folder/'learning-os.sqlite3').read_bytes()
        with self.assertRaises(ProfileError): self.create()
        self.assertEqual((folder/'learning-os.sqlite3').read_bytes(), before)

    def test_unknown_unmarked_state_never_opened_or_migrated(self):
        folder = self.root/'old'; folder.mkdir(parents=True)
        database = folder/'learning-os.sqlite3'; database.write_bytes(b'OLD-STATE-NOT-READ')
        with patch('sqlite3.connect', side_effect=AssertionError('database opened')):
            with self.assertRaises(ProfileError): open_profile(folder)
        self.assertEqual(database.read_bytes(), b'OLD-STATE-NOT-READ')

    def test_interrupted_initialization_preserves_evidence_and_refuses_resume(self):
        with patch('learning_os.ingestion.storage.upgrade_catalog', side_effect=RuntimeError('synthetic')):
            with self.assertRaises(ProfileError): self.create()
        folder = self.proposal.folder
        self.assertTrue((folder/'profile.json').exists())
        self.assertEqual(json.loads((folder/'profile.json').read_text())['status'], 'creating')
        before = (folder/'learning-os.sqlite3').read_bytes()
        with self.assertRaises(ProfileError): open_profile(folder)
        self.assertEqual((folder/'learning-os.sqlite3').read_bytes(), before)

    def test_unsupported_version_is_read_only_and_never_auto_migrated(self):
        folder = self.create()
        with closing(sqlite3.connect(folder/'learning-os.sqlite3')) as db:
            db.execute('UPDATE metadata SET version=99')
            db.commit()
        before = (folder/'learning-os.sqlite3').read_bytes()
        with self.assertRaises(ProfileError): open_profile(folder)
        self.assertEqual((folder/'learning-os.sqlite3').read_bytes(), before)

    def test_no_historical_or_provider_state_root_can_be_adopted(self):
        for part in ('.hermes', '.learning-os-offline-state', '.learning-os-gate-b', '.learning-os-m7-accounting', 'profiles'):
            with self.subTest(part=part):
                with self.assertRaises(ProfileError): propose_profile(Path(self.temp.name)/part/'state', 'Test')

    def test_changed_marker_and_foreign_files_fail_closed(self):
        folder = self.create(); marker = folder/'profile.json'
        original = marker.read_bytes()
        value = json.loads(original); value['real_provider'] = True
        marker.write_text(json.dumps(value), encoding='utf-8')
        with self.assertRaises(ProfileError): open_profile(folder)
        marker.write_bytes(original)
        self.assertEqual(open_profile(folder), folder)

    def test_root_and_identity_are_bound(self):
        folder = self.create(); marker = folder/'profile.json'
        value = json.loads(marker.read_text()); value['id'] = '0'*32
        marker.write_text(json.dumps(value), encoding='utf-8')
        with self.assertRaises(ProfileError): open_profile(folder)

    def test_explicit_fresh_v5_profile_does_not_upgrade_existing_v4_profile(self):
        old=self.create();before=(old/'learning-os.sqlite3').read_bytes()
        proposal=propose_profile(self.root,'Biblioteca nova')
        new=create_profile(proposal,proposal.confirmation,schema_version=5)
        self.assertEqual(open_profile(old),old);self.assertEqual(open_profile(new),new)
        self.assertEqual((old/'learning-os.sqlite3').read_bytes(),before)
        with closing(sqlite3.connect(new/'learning-os.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT version FROM metadata').fetchone()[0],5)
            self.assertEqual(db.execute('SELECT count(*) FROM source_access_log').fetchone()[0],0)
        value=json.loads((new/'profile.json').read_bytes());self.assertEqual(value['schema'],2)
        value['database_version']=4;(new/'profile.json').write_text(json.dumps(value))
        with self.assertRaises(ProfileError):open_profile(new)

    def test_v5_migration_failure_preserves_incomplete_new_profile_and_original_v4(self):
        old=self.create();before=(old/'learning-os.sqlite3').read_bytes()
        proposal=propose_profile(self.root,'Interrompido')
        with patch('learning_os.ingestion.v1_storage.checkpoint',side_effect=RuntimeError('interrupted')):
            with self.assertRaises(ProfileError):create_profile(proposal,proposal.confirmation,schema_version=5)
        self.assertEqual((old/'learning-os.sqlite3').read_bytes(),before)
        self.assertEqual(json.loads((proposal.folder/'profile.json').read_bytes())['status'],'creating')
        with closing(sqlite3.connect(proposal.folder/'learning-os.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT version FROM metadata').fetchone()[0],4)
            self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE name='source_access_log'").fetchone())
        with self.assertRaises(ProfileError):open_profile(proposal.folder)

    def test_reviewed_material_is_bound_before_fresh_v4_profile_finishes(self):
        def setup(harness):
            from learning_os.ingestion.catalog import import_document, private_view, approve, close_review
            from learning_os.ingestion.pdf import extract,read_source
            from learning_os.harness.session_lifecycle import _ClosureProof
            from tests.learning_os.test_ingestion import SOURCE
            identity=import_document(harness._store,extract(read_source(SOURCE)),b'\x89PNG\r\n\x1a\nSYNTHETIC_PREVIEW')
            private_view(harness._store,identity,'answer_page','synthetic-review')
            approve(harness._store,identity,identity)
            close_review(harness._store,identity,_ClosureProof('review-to-reading'))
            harness.begin_imported('a',identity)
        folder=create_profile(self.proposal,self.proposal.confirmation,prepare_sources=setup)
        with closing(sqlite3.connect(folder/'learning-os.sqlite3')) as db:
            self.assertEqual(db.execute('SELECT count(*) FROM catalog_bindings').fetchone()[0],2)
            self.assertEqual(db.execute('SELECT count(*) FROM attempts').fetchone()[0],0)
            self.assertEqual(db.execute('SELECT kind FROM answer_exposures').fetchall(),[('answer_page',)])


if __name__ == '__main__': unittest.main()
