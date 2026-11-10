"""Complete diagnostic coverage never converts failed stages into authority."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock,patch

from learning_os.app import certification as cert


class CertificationExecutionTests(unittest.TestCase):
    def test_protected_delta_identifies_changed_missing_and_unchanged_bytes(self):
        import hashlib
        with tempfile.TemporaryDirectory(prefix='learning-os-protected-delta-') as home:
            root=Path(home);changed=root/'changed.md';stable=root/'stable.md'
            changed.write_bytes(b'AFTER');stable.write_bytes(b'STABLE')
            protected={'changed.md':hashlib.sha256(b'BEFOR').hexdigest(),
                       'stable.md':hashlib.sha256(b'STABLE').hexdigest(),'missing.md':'a'*64}
            with patch.object(cert,'PROJECT',root):rows=cert.protected_mismatches(protected)
            self.assertEqual({r['path'] for r in rows},{'changed.md','missing.md'})
            self.assertEqual(rows[0]['expected_sha256'],protected['changed.md'])
            self.assertEqual(rows[0]['actual_sha256'],hashlib.sha256(b'AFTER').hexdigest())
            self.assertIsNone(rows[1]['actual_sha256'])

    def test_protected_change_keeps_before_hashes_and_never_mints_authority(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-protected-delta-') as home:
            root=Path(home);(root/'progress.md').write_text('changed');writes=[]
            before={'progress.md':'a'*64}
            run=SimpleNamespace(path=root,specs=[],write=lambda name,value:writes.append((name,value)))
            args=SimpleNamespace(enable_offline_surface=False,report=None,state_directory=None)
            with patch.object(cert,'PROJECT',root),patch.object(cert,'current_fingerprints',return_value={}),\
                 patch.object(cert,'snapshot_metadata'),patch.object(cert,'_protected',return_value=before),\
                 patch.object(cert,'historical_integrity',return_value={}),patch.object(cert,'specs',return_value=[]),\
                 patch.object(cert,'RunEvidence',return_value=run),patch.object(cert,'execute_stages',return_value=([],[])),\
                 patch.object(cert,'validate_complete') as complete,patch.object(cert,'_executed_certificate') as authority:
                with self.assertRaisesRegex(RuntimeError,'protected_evidence_changed'):cert.certify(args)
            complete.assert_not_called();authority.assert_not_called()
            self.assertEqual(next(v for n,v in writes if n=='failure.json')['protected_before'],before)
            self.assertEqual(next(v for n,v in writes if n=='protected-mismatch.json')['files'][0]['path'],'progress.md')

    def test_clean_failed_stage_does_not_omit_following_independent_stage(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-cert-execution-') as home:
            root=Path(home);(root/'stages').mkdir()
            fp=root/'fingerprints.json';fp.write_text('{}')
            run=SimpleNamespace(path=root,specs=[{'name':'first'},{'name':'second'}])
            def execute(args,spec,directory):
                record={'name':spec['name'],'remaining_pids':[],'scratch_removed':True}
                if spec['name']=='first':
                    (directory/'first.json').write_text(json.dumps(record))
                    raise RuntimeError('PRIVATE_SENTINEL')
                return record
            with patch.object(cert,'check_snapshot'),patch.object(cert,'run_stage',side_effect=execute) as child:
                records,failed=cert.execute_stages(None,run,{},None,fp)
            self.assertEqual([r['name'] for r in records],['first','second'])
            self.assertEqual([f['stage'] for f in failed],['first'])
            self.assertEqual(child.call_count,2);self.assertNotIn('PRIVATE_SENTINEL',json.dumps(failed))

    def test_uncertain_cleanup_stops_before_any_following_stage(self):
        for extra in ({'remaining_pids':[42]},{'scratch_removed':False},{'cleanup_error':{}},{'handle_error':{}},{'join_error':{}}):
            with self.subTest(extra=extra),tempfile.TemporaryDirectory(prefix='learning-os-cert-execution-') as home:
                root=Path(home);(root/'stages').mkdir();fp=root/'fp.json';fp.write_text('{}')
                run=SimpleNamespace(path=root,specs=[{'name':'first'},{'name':'second'}])
                record={'remaining_pids':[],'scratch_removed':True,**extra}
                def fail(*unused):
                    (root/'stages/first.json').write_text(json.dumps(record));raise RuntimeError('failed')
                with patch.object(cert,'check_snapshot'),patch.object(cert,'run_stage',side_effect=fail) as child:
                    with self.assertRaises(RuntimeError):cert.execute_stages(None,run,{},None,fp)
                self.assertEqual(child.call_count,1)

    def test_changed_snapshot_stops_before_a_test_or_report_can_be_reused(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-cert-execution-') as home:
            root=Path(home);fp=root/'fp.json';fp.write_text('{}')
            run=SimpleNamespace(path=root,specs=[{'name':'first'}])
            with patch.object(cert,'check_snapshot',side_effect=RuntimeError('changed')),patch.object(cert,'run_stage') as child:
                with self.assertRaises(RuntimeError):cert.execute_stages(None,run,{},None,fp)
            child.assert_not_called()

    def test_cancellation_is_never_treated_as_a_clean_stage_failure(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-cert-execution-') as home:
            root=Path(home);fp=root/'fp.json';fp.write_text('{}')
            run=SimpleNamespace(path=root,specs=[{'name':'first'},{'name':'second'}])
            with patch.object(cert,'check_snapshot'),patch.object(cert,'run_stage',side_effect=KeyboardInterrupt) as child:
                with self.assertRaises(KeyboardInterrupt):cert.execute_stages(None,run,{},None,fp)
            self.assertEqual(child.call_count,1)

    def test_failed_inventory_cannot_mint_a_certificate_or_validate_as_complete(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-cert-execution-') as home:
            root=Path(home);writes=[]
            run=SimpleNamespace(path=root,specs=[],write=lambda name,value:writes.append((name,value)))
            args=SimpleNamespace(enable_offline_surface=False,report=None,state_directory=None)
            with patch.object(cert,'current_fingerprints',return_value={}),patch.object(cert,'snapshot_metadata'),\
                 patch.object(cert,'_protected',return_value={}),patch.object(cert,'historical_integrity',return_value={}),\
                 patch.object(cert,'specs',return_value=[]),patch.object(cert,'RunEvidence',return_value=run),\
                 patch.object(cert,'execute_stages',return_value=([{'name':'failed'}],[{'stage':'failed'}])),\
                 patch.object(cert,'validate_complete') as complete,patch.object(cert,'_executed_certificate') as authority:
                with self.assertRaisesRegex(RuntimeError,'release_required_stages_failed'):cert.certify(args)
            complete.assert_not_called();authority.assert_not_called()
            self.assertTrue(any(name=='failed-stages.json' for name,value in writes))

