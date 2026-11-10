import json
import sqlite3
import tempfile
import unittest
from types import SimpleNamespace
from pathlib import Path
from unittest.mock import patch
from learning_os.surface.restart_uat import reviewed_temp_state
from learning_os.surface.projection import PROJECT
from learning_os.ingestion.pdf import PDF_SHA


class RestartUatTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-m6c-');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)

    def seed(self,version=4):
        (self.root/'.catalog-development.json').write_text(json.dumps(
            {'kind':'learning-os-6c-disposable','source_sha256':PDF_SHA}))
        db=sqlite3.connect(self.root/'learning-os.sqlite3')
        try:db.execute('CREATE TABLE metadata(version INTEGER)');db.execute('INSERT INTO metadata VALUES(?)',(version,));db.commit()
        finally:db.close()
        (self.root/'surface.sqlite3').write_bytes(b'synthetic')

    def test_real_state_refused_before_sqlite_open(self):
        with patch('sqlite3.connect') as connect:
            with self.assertRaises(ValueError):reviewed_temp_state(PROJECT/'.learning-os-offline-state')
            connect.assert_not_called()

    def test_empty_temp_root_never_seeds_or_ingests(self):
        with self.assertRaises(ValueError):reviewed_temp_state(self.root)
        self.assertEqual(list(self.root.iterdir()),[])

    def test_existing_temp_v4_only_read_and_unchanged(self):
        self.seed();before={p.name:p.read_bytes() for p in self.root.iterdir()}
        self.assertEqual(reviewed_temp_state(self.root),self.root.resolve())
        self.assertEqual(before,{p.name:p.read_bytes() for p in self.root.iterdir()})

    def test_v3_is_refused_without_migration(self):
        self.seed(3);before=(self.root/'learning-os.sqlite3').read_bytes()
        with self.assertRaises(ValueError):reviewed_temp_state(self.root)
        self.assertEqual(before,(self.root/'learning-os.sqlite3').read_bytes())

    def test_missing_journal_cannot_be_recreated(self):
        self.seed();(self.root/'surface.sqlite3').unlink()
        with self.assertRaises(ValueError):reviewed_temp_state(self.root)
        self.assertFalse((self.root/'surface.sqlite3').exists())

    def test_changed_source_identity_refused(self):
        self.seed();(self.root/'.catalog-development.json').write_text('{}')
        with self.assertRaises(ValueError):reviewed_temp_state(self.root)

    def test_no_reports_or_real_launcher_in_restart_entrypoint(self):
        source=(PROJECT/'learning_os/surface/restart_uat.py').read_text()
        self.assertIn('immutable_root=RUNS',source)
        for text in ('smoke_launcher','second_launcher','third_launcher','KIMI_API_KEY','authorize('):
            self.assertNotIn(text,source)

    def test_fresh_catalog_certification_routes_all_artifacts_to_unique_run(self):
        from learning_os.surface.catalog_certification import certify
        from learning_os.surface.run_evidence import verify_run
        old=self.root/'old.json';old.write_bytes(b'old-evidence')
        planned=[{'name':'browser_'+n,'kind':'browser','expected':[]} for n in ('original','forwarded')]
        def stage(args,spec,directory):
            first=spec['name']=='browser_original'
            result=({'browser_checks':53,'renderer':{'renderer_checks':6}} if first else
                {'gate_a_browser_checks':61,'replayed_surface_checks':{'renderer':{'renderer_checks':6}}})
            record={'name':spec['name'],'run_id':spec['run_id'],'snapshot':spec['snapshot'],
                'exit_code':0,'timeout':False,'remaining_pids':[],'scratch_removed':True,
                'telemetry':{'run_id':spec['run_id'],'tests':[]},'result':result}
            (directory/(spec['name']+'.json')).write_text(json.dumps(record))
            return record
        from contextlib import ExitStack
        with ExitStack() as stack:
            for name,value in {'fingerprints':{'application':'a'},'snapshot_metadata':{},'preserved_evidence':{},
                    'historical_integrity':{},'stage_specs':planned}.items():
                stack.enter_context(patch('learning_os.surface.catalog_certification.'+name,return_value=value))
            for name in ('assert_unchanged','check_snapshot'):stack.enter_context(patch('learning_os.surface.catalog_certification.'+name))
            stack.enter_context(patch('learning_os.surface.catalog_certification.run_stage',side_effect=stage))
            stack.enter_context(patch('learning_os.surface.catalog_certification.REPORT',old))
            certificate,report=certify(SimpleNamespace(enable_offline_surface=False,report=None),immutable_root=self.root/'runs')
        self.assertEqual(old.read_bytes(),b'old-evidence')
        actual=verify_run(report['immutable_run_directory'])
        self.assertEqual(len(actual['stages']),2)
        self.assertIsNotNone(certificate)


if __name__=='__main__':unittest.main()
