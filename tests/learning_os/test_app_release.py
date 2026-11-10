"""Release authority must not be recoverable from diagnostic JSON alone."""
import tempfile
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from learning_os.app.release import (_FreshReleaseCertificate, ReleaseAuthority,
    issue_release, load_release, configuration, ReleaseError)


class ApplicationReleaseTests(unittest.TestCase):
    def args(self):
        return SimpleNamespace(ingestion=True,complete_session=True,**{n:Path('C:/SYNTHETIC')/n for n in (
            'core_python','hermes_source','hermes_python','hermes_site_packages','browser_node',
            'browser_node_modules','browser_executable','source_pdf','poppler')})

    def test_certificates_and_authorities_have_no_public_constructor(self):
        for cls in (_FreshReleaseCertificate,ReleaseAuthority):
            with self.assertRaises(ReleaseError): cls()

    def test_old_or_forged_reports_never_issue_release(self):
        for value in (None,{'passed':True,'python_tests':9999},SimpleNamespace(fingerprints={})):
            with patch('learning_os.app.release.fingerprints',side_effect=AssertionError('must reject before hashing')):
                with self.assertRaises(ReleaseError): issue_release(value,self.args())

    def test_missing_release_never_falls_back_to_report_or_development_mode(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-release-artifacts-test-') as temp:
            root=Path(temp).resolve()
            with patch('learning_os.app.release.PROJECT',root):
                with self.assertRaises(ReleaseError): load_release()

    def test_changed_pointer_and_secret_paths_rejected_before_runtime_probe(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-release-artifacts-test-') as temp:
            root=Path(temp).resolve(); folder=root/'.learning-os-release';folder.mkdir()
            for value in ('{}','{"release_id":"../profiles/learning-os"}','{"release_id":"'+('1'*32)+'","real":true}'):
                (folder/'current.json').write_text(value)
                with patch('learning_os.app.release.PROJECT',root), patch('learning_os.app.release.fingerprints',side_effect=AssertionError('must not probe')):
                    with self.assertRaises(ReleaseError): load_release()

    def test_configuration_has_only_offline_path_arguments(self):
        value=configuration(self.args())
        self.assertEqual(value['mode'],'offline-synthetic-only')
        self.assertFalse(value['capabilities']['real_provider'])
        self.assertNotIn('api_key',str(value))
        self.assertEqual(len(value['arguments']),9)

    def test_configuration_refuses_profile_and_relative_paths(self):
        for path in ('relative','C:/SYNTHETIC/profiles/learning-os','C:/SYNTHETIC/.hermes'):
            args=self.args();args.hermes_source=Path(path)
            with self.assertRaises(ReleaseError): configuration(args)

    def test_no_incomplete_certificate_can_be_consumed(self):
        certificate=object.__new__(_FreshReleaseCertificate)
        with self.assertRaises(ReleaseError): issue_release(certificate,self.args())

    def test_unsealed_json_cannot_select_any_runtime_files_to_hash(self):
        with tempfile.TemporaryDirectory(prefix='learning-os-release-artifacts-test-') as temp:
            root=Path(temp).resolve();folder=root/'.learning-os-release'/('1'*32);folder.mkdir(parents=True)
            (folder.parent/'current.json').write_text(json.dumps({'release_id':'1'*32}))
            config=configuration(self.args());config['arguments']['core_python']='C:/SYNTHETIC/private-key.txt'
            (folder/'acceptance.json').write_text(json.dumps({'schema':1,'configuration':config,'inventory':[]}))
            (folder/'release.bin').write_bytes(b'not-a-seal')
            with patch('learning_os.app.release.PROJECT',root), \
                 patch('learning_os.app.release.fingerprints',side_effect=AssertionError('untrusted path access')):
                with self.assertRaises(ReleaseError):load_release()

    def test_launcher_bytes_are_in_same_initial_and_stage_fingerprint_inventory(self):
        from learning_os.surface import certification as cert,offline_stages as stages
        with tempfile.TemporaryDirectory(prefix='learning-os-launcher-integrity-test-') as temp:
            root=Path(temp).resolve();launcher=root/'Learning_OS.vbs';launcher.write_text('ORIGINAL')
            before=cert.digest_tree(root,cert.APPLICATION_SUFFIXES,directories=cert.APPLICATION_DIRECTORIES)
            launcher.write_text('CHANGED')
            with patch.object(stages,'PROJECT',root),patch.object(stages,'snapshot_metadata',return_value={}):
                with self.assertRaises(RuntimeError):stages.check_snapshot(None,{'application':before},{})

    def test_failed_candidate_verification_never_replaces_published_release(self):
        from learning_os.app import release
        from learning_os.surface.projection import PIN
        with tempfile.TemporaryDirectory(prefix='learning-os-release-artifacts-test-') as temp:
            root=Path(temp).resolve();directory=root/'.learning-os-release';directory.mkdir()
            pointer=directory/'current.json';pointer.write_text('{"release_id":"'+('0'*32)+'"}')
            original=pointer.read_bytes()
            run=root/'docs/setup/learning-os-v1-runs'/('2'*32);run.mkdir(parents=True)
            (run/'manifest.json').write_text('{}')
            fp={'hermes_commit':PIN,'application':'a'*64,'hermes_code':'b'*64,
                'dependencies':'c'*64,'runtime_configuration':'d'*64}
            certificate=release._executed_certificate(run,self.args(),fp)
            with patch.object(release,'PROJECT',root),patch.object(release,'current_fingerprints',return_value=fp), \
                 patch.object(release,'_check_report',return_value=[]), \
                 patch.object(release,'seal_metadata',return_value=b'SYNTHETIC-SEAL'), \
                 patch.object(release,'_open_release',side_effect=ReleaseError('candidate_failed')):
                with self.assertRaises(ReleaseError):issue_release(certificate,self.args())
                self.assertEqual(pointer.read_bytes(),original)
                with self.assertRaises(ReleaseError):issue_release(certificate,self.args())

    def test_release_inventory_preserves_all_7cd_stages(self):
        from learning_os.app.certification import specs
        from learning_os.surface.controlled_certification import specs as old
        args=self.args()
        current=specs(args);prior=old(args)
        self.assertEqual(len(prior),124)
        self.assertEqual(sum(len(s['expected']) for s in prior)+8,957)
        for item in prior:self.assertIn(item,current)
        names=[s['name'] for s in current]
        self.assertEqual(len(names),len(set(names)))
        ids=[i for s in current for i in s['expected']]
        self.assertEqual(len(ids),len(set(ids)))
        for module in ('test_app_profiles','test_release_seal','test_workspace','test_app_release'):
            self.assertTrue(any(module+'.' in i for i in ids))
        self.assertEqual([s['name'] for s in current[-2:]],['browser_original','browser_forwarded'])

    def test_caller_options_cannot_shrink_the_mandatory_inventory(self):
        from learning_os.app.certification import specs
        args=self.args();before=specs(args)
        args.ingestion=False;args.complete_session=False
        self.assertEqual(specs(args),before)

    def test_surface_checks_run_before_long_provider_inventory_without_omission(self):
        from learning_os.app.certification import specs
        from learning_os.surface.controlled_certification import specs as old
        args=self.args();current=specs(args);prior=old(args)
        names=[s['name'] for s in current]
        self.assertEqual(names[0],'original')
        self.assertLess(names.index('session_browser_checks_01'),names.index('smoke_runtime_checks_01'))
        self.assertLess(names.index('offline_application_units'),names.index('smoke_runtime_checks_01'))
        for spec in prior:self.assertEqual(current.count(spec),1)


if __name__=='__main__': unittest.main()
