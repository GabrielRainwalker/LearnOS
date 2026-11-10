import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

from learning_os.surface.process_tree import Job, file_owners
from learning_os.surface.session import isolated_env


class ProcessOwnershipTests(unittest.TestCase):
    def test_timed_out_stage_reaps_tree_preserves_primary_and_cleans_sqlite(self):
        from types import SimpleNamespace
        from learning_os.surface.offline_stages import run_stage
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            spec = {'name':'lock_timeout','kind':'module','module':'tests.learning_os.stage_fixture',
                    'arguments':[], 'expected':[]}
            with self.assertRaises(RuntimeError):
                run_stage(SimpleNamespace(core_python=Path(sys.executable)), spec, directory, timeout=2)
            result = json.loads((directory/'lock_timeout.json').read_text())
            self.assertTrue(result['timeout'])
            self.assertEqual(result['primary_error'], 'TimeoutExpired')
            self.assertEqual(result['remaining_pids'], [])
            self.assertTrue(result['scratch_removed'])
            self.assertNotIn('cleanup_error', result)
            self.assertTrue(any(r['file']=='owner.db' and r['pids'] for r in result['resource_owners_before_termination']))

    def test_killing_only_suite_parent_leaves_identified_sqlite_owner(self):
        # Exact old lifecycle: suite parent dies, its AIAgent-like descendant
        # still owns a SQLite connection/transaction and denies deletion.
        with tempfile.TemporaryDirectory(prefix='learning-os-lock-proof-') as folder:
            home = Path(folder)
            db = home / 'core.db'
            child_code = "import sqlite3,sys,time,os; d=sqlite3.connect(sys.argv[1]); d.execute('CREATE TABLE t(x)'); d.execute('BEGIN IMMEDIATE'); d.execute('INSERT INTO t VALUES(1)'); print(os.getpid(),flush=True); time.sleep(25); d.close()"
            parent_code = "import subprocess,sys; sys.stdin.readline(); p=subprocess.Popen([sys.executable,'-B','-c',sys.argv[1],sys.argv[2]],stdout=subprocess.PIPE,text=True); print(p.stdout.readline().strip(),flush=True); p.wait()"
            with JobContext() as job:
                with subprocess.Popen([sys.executable, '-B', '-c', parent_code, child_code, str(db)],
                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                        text=True, env=isolated_env(home)) as parent:
                    job.assign(parent)
                    parent.stdin.write('RUN\n'); parent.stdin.flush()
                    owner = int(parent.stdout.readline())
                    self.assertIn(owner, job.pids())
                    parent.kill(); parent.wait(5)
                    self.assertIn(owner, job.pids())
                    owners = file_owners(db)
                    self.assertIn(owner, owners)
                    with self.assertRaises(PermissionError) as error:
                        db.unlink()
                    self.assertEqual(error.exception.winerror, 32)
                    self.evidence = {'suite_parent': parent.pid, 'sqlite_owner': owner,
                                     'restart_manager_owners': owners, 'parent_exit_code': parent.returncode}
                    print('SQLITE_OWNER_PROOF ' + json.dumps(self.evidence), flush=True)
                    job.terminate(); job.join()
                    self.assertEqual(job.pids(), [])
                    db.unlink()
                    self.assertFalse(db.exists())

    def test_normal_job_drains_before_cleanup(self):
        with JobContext() as job, subprocess.Popen([sys.executable, '-B', '-c',
                "import sys; sys.stdin.readline()"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                stderr=subprocess.PIPE, text=True) as child:
            job.assign(child)
            child.communicate('RUN\n', timeout=10)
            job.join()
            self.assertEqual(child.returncode, 0)
            self.assertEqual(job.pids(), [])


class JobContext(Job):
    def __enter__(self): return self
    def __exit__(self, *_):
        try:
            if self.pids(): self.terminate()
            self.join()
        finally: self.close()


class AggregateValidationTests(unittest.TestCase):
    def sample(self):
        return ({'kind':'unittest','expected':['mandatory.test'],'snapshot':'current'},
                {'exit_code':0,'timeout':False,'remaining_pids':[],'scratch_removed':True,'snapshot':'current',
                 'telemetry':{'tests':[{'id':'mandatory.test','outcome':'passed'}]}})

    def test_valid_complete_stage(self):
        from learning_os.surface.offline_stages import validate_stage
        validate_stage(*self.sample())

    def test_missing_duplicate_or_wrong_test_identity_denied(self):
        from learning_os.surface.offline_stages import validate_stage
        for ids in ([],['mandatory.test','mandatory.test'],['unrelated.test']):
            spec, record = self.sample()
            record['telemetry']['tests'] = [{'id':identity,'outcome':'passed'} for identity in ids]
            with self.assertRaises(RuntimeError): validate_stage(spec, record)

    def test_skips_errors_expected_failures_and_running_tests_denied(self):
        from learning_os.surface.offline_stages import validate_stage
        for outcome in ('running','skipped','failure','error','expected_failure_refused','subtest_failure'):
            spec, record = self.sample()
            record['telemetry']['tests'][0]['outcome'] = outcome
            with self.assertRaises(RuntimeError): validate_stage(spec, record)

    def test_timeout_nonzero_leftover_or_cleanup_failure_denied(self):
        from learning_os.surface.offline_stages import validate_stage
        for changes in ({'timeout':True},{'exit_code':1},{'remaining_pids':[123]},{'cleanup_error':{}},
                        {'scratch_removed':False},{'unexpected_descendants':True},{'join_error':{}}):
            spec, record = self.sample()
            record.update(changes)
            with self.assertRaises(RuntimeError): validate_stage(spec, record)

    def test_fingerprint_mismatch_denied(self):
        from learning_os.surface.offline_stages import validate_stage
        spec, record = self.sample()
        record['snapshot'] = 'stale'
        with self.assertRaises(RuntimeError): validate_stage(spec, record)

    def test_missing_stage_and_altered_inventory_denied(self):
        from types import SimpleNamespace
        from learning_os.surface.offline_stages import inventory, validate_aggregate
        from learning_os.surface.projection import PIN
        args = SimpleNamespace(**{name:Path('synthetic') for name in ('hermes_source','hermes_python','hermes_site_packages',
                                'browser_node','browser_node_modules','browser_executable')})
        report={'inventory':inventory(),'fingerprints':{'hermes_commit':PIN},'stages':[]}
        with self.assertRaises(RuntimeError): validate_aggregate(report,args)
        report['inventory']['smoke_runtime_checks'] = []
        with self.assertRaises(RuntimeError): validate_aggregate(report,args)

    def test_snapshot_content_or_dependency_metadata_drift_denied(self):
        from unittest.mock import patch
        from learning_os.surface.offline_stages import check_snapshot
        for app, metadata in (('changed',{'old':1}),('same',{'new':1})):
            with patch('learning_os.surface.offline_stages.digest_tree',return_value=app), \
                 patch('learning_os.surface.offline_stages.snapshot_metadata',return_value=metadata):
                with self.assertRaises(RuntimeError): check_snapshot(None,{'application':'same'},{'old':1})

    def test_runtime_partitions_cover_all_methods_exactly_once(self):
        from types import SimpleNamespace
        from learning_os.surface.offline_stages import inventory, stage_plan, RUNTIMES
        args=SimpleNamespace(**{name:Path('synthetic') for name in ('hermes_source','hermes_python','hermes_site_packages',
                                'browser_node','browser_node_modules','browser_executable')})
        selected=inventory()
        planned=list(stage_plan(args,selected))
        for module,_,count in RUNTIMES:
            parts=[s for s in planned if s.get('module')=='tests.learning_os.'+module]
            ids=[identity for part in parts for identity in part['expected']]
            self.assertEqual(ids,selected[module])
            self.assertEqual(len(set(ids)),count)
            self.assertTrue(all(len(part['expected']) <= 5 for part in parts))
