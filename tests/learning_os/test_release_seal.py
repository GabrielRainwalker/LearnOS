"""Windows release metadata integrity, not provider or startup authorization."""
import copy
import json
import tempfile
import unittest
from pathlib import Path
from learning_os.app.release_seal import seal_metadata,open_metadata,ReleaseError,CAPABILITIES
from learning_os.surface.projection import PIN


class ReleaseSealTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='learning-os-release-test-');self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve()
        self.fp={'hermes_commit':PIN,'application':'a'*64,'hermes_code':'b'*64,
                 'dependencies':'c'*64,'runtime_configuration':'d'*64}
        self.metadata={'schema':1,'scope':'offline-release-metadata','release_id':'1'*32,
            'root':str(self.root),'fingerprints':self.fp,'run_id':'2'*32,
            'run_manifest_sha256':'e'*64,'acceptance_sha256':'f'*64,
            'issued_at':1792959863,'capabilities':dict(CAPABILITIES)}

    def sealed(self):return seal_metadata(self.metadata,self.root)

    def test_actual_windows_round_trip_keeps_exact_metadata(self):
        blob=self.sealed()
        self.assertNotIn(b'offline-release-metadata',blob)
        self.assertEqual(open_metadata(blob,self.root,self.fp),self.metadata)

    def test_json_report_alone_is_not_a_seal(self):
        with self.assertRaises(ReleaseError):open_metadata(json.dumps(self.metadata).encode(),self.root,self.fp)

    def test_changed_or_truncated_blob_is_rejected(self):
        blob=self.sealed()
        for altered in (blob[:-3],blob[:30]+bytes([blob[30]^1])+blob[31:],b'',b'{}'):
            with self.subTest(length=len(altered)):
                with self.assertRaises(ReleaseError):open_metadata(altered,self.root,self.fp)

    def test_other_installation_root_cannot_reuse_the_seal(self):
        other=self.root/'copy';other.mkdir()
        with self.assertRaises(ReleaseError):open_metadata(self.sealed(),other,self.fp)

    def test_current_code_and_dependency_changes_invalidate_metadata(self):
        blob=self.sealed()
        for field in ('application','dependencies','hermes_code','runtime_configuration'):
            changed={**self.fp,field:'9'*64}
            with self.assertRaises(ReleaseError):open_metadata(blob,self.root,changed)

    def test_no_paid_or_execution_capability_can_be_sealed(self):
        for field in ('real_provider','provider_credentials','live_grants','learner_code_execution','real_state_migration'):
            changed=copy.deepcopy(self.metadata);changed['capabilities'][field]=True
            with self.assertRaises(ReleaseError):seal_metadata(changed,self.root)

    def test_extra_fields_missing_bindings_and_wrong_pin_are_rejected(self):
        for mutation in ({'api_key':'SYNTHETIC-NOT-A-KEY'},{'issued_at':True},{'scope':'live'},
                         {'fingerprints':{**self.fp,'hermes_commit':'0'*40}}):
            with self.assertRaises(ReleaseError):seal_metadata({**self.metadata,**mutation},self.root)
        changed=copy.deepcopy(self.metadata);del changed['acceptance_sha256']
        with self.assertRaises(ReleaseError):seal_metadata(changed,self.root)

    def test_metadata_root_must_match_and_secret_paths_are_refused(self):
        with self.assertRaises(ReleaseError):seal_metadata({**self.metadata,'root':str(self.root/'other')},self.root)
        for root in (Path('relative'),Path('C:/SYNTHETIC/profiles/learning-os'),Path('C:/SYNTHETIC/.hermes')):
            with self.assertRaises(ReleaseError):open_metadata(b'not-a-seal',root,self.fp)

    def test_full_runtime_fingerprints_are_bound_without_unknown_fields(self):
        extended={**self.fp,'browser_driver':'7'*64,'source_manifest':'8'*64}
        value={**self.metadata,'fingerprints':extended}
        blob=seal_metadata(value,self.root)
        self.assertEqual(open_metadata(blob,self.root,extended),value)
        with self.assertRaises(ReleaseError):open_metadata(blob,self.root,self.fp)
        with self.assertRaises(ReleaseError):
            seal_metadata({**value,'fingerprints':{**extended,'arbitrary':'9'*64}},self.root)


if __name__=='__main__':unittest.main()
