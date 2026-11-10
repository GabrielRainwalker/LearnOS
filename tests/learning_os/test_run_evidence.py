"""Publication corruption tests; synthetic evidence cannot activate a runtime."""
import copy
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.run_evidence import RunEvidence, verify_run


class RunEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.spec={'name':'unit','kind':'unittest','expected':['synthetic.test'],'snapshot':'a'*64}
        self.run=RunEvidence(self.root,{'application':'a'*64},[self.spec],scope='synthetic-test')
        self.spec=self.run.specs[0]
        self.record={'name':'unit','snapshot':self.spec['snapshot'],'run_id':self.run.identity,
            'exit_code':0,'timeout':False,'remaining_pids':[],'scratch_removed':True,
            'telemetry':{'run_id':self.run.identity,'tests':[{'id':'synthetic.test','outcome':'passed'}]}}

    def publish(self):
        self.run.write('stages/unit.json',self.record)
        return self.run.finish([self.record],{'final_fingerprints':self.run.fingerprints})

    def test_roundtrip_independent_relationship_validation(self):
        self.publish();report=verify_run(self.run.path)
        self.assertTrue(report['focused_passed']);self.assertFalse(report['full_certification'])

    def test_distinct_executions_never_share_directory(self):
        other=RunEvidence(self.root,self.run.fingerprints,[],scope='synthetic-test')
        self.assertNotEqual(other.path,self.run.path)

    def test_overwrite_refused(self):
        self.run.write('stages/unit.json',self.record)
        with self.assertRaises(FileExistsError):self.run.write('stages/unit.json',self.record)

    def test_partial_run_and_crash_before_manifest_refused(self):
        self.run.write('stages/unit.json',self.record)
        with self.assertRaises((ValueError,FileNotFoundError)):verify_run(self.run.path)

    def test_missing_stage_refused(self):
        with self.assertRaises((ValueError,FileNotFoundError)):self.run.finish([self.record],{})

    def test_wrong_execution_identity_refused(self):
        self.record['run_id']='0'*32
        self.run.write('stages/unit.json',self.record)
        with self.assertRaises((RuntimeError,ValueError)):self.run.finish([self.record],{})

    def test_wrong_child_identity_refused(self):
        self.record['telemetry']['run_id']='0'*32
        self.run.write('stages/unit.json',self.record)
        with self.assertRaises((RuntimeError,ValueError)):self.run.finish([self.record],{})

    def test_failed_skipped_or_incomplete_inventory_refused(self):
        for field in ('failure','skipped','running'):
            record=copy.deepcopy(self.record);record['telemetry']['tests'][0]['outcome']=field
            with self.assertRaises(RuntimeError):self.run.check_records([record])
        with self.assertRaises(RuntimeError):self.run.check_records([])

    def test_stage_tampering_refused(self):
        self.publish();p=self.run.path/'stages/unit.json';p.write_text('{}')
        with self.assertRaises(ValueError):verify_run(self.run.path)

    def test_report_tampering_refused(self):
        self.publish();(self.run.path/'report.json').write_text('{}')
        with self.assertRaises(ValueError):verify_run(self.run.path)

    def test_missing_artifact_refused(self):
        self.publish();(self.run.path/'stages/unit.json').unlink()
        with self.assertRaises(ValueError):verify_run(self.run.path)

    def test_unmanifested_artifact_refused(self):
        self.publish();(self.run.path/'extra.json').write_text('{}')
        with self.assertRaises(ValueError):verify_run(self.run.path)

    def test_manifest_tampering_refused(self):
        self.publish();(self.run.path/'manifest.json').write_text('{}')
        with self.assertRaises(ValueError):verify_run(self.run.path)

    def test_partial_publication_no_completion_seal_refused(self):
        self.publish();(self.run.path/'complete.json').unlink()
        with self.assertRaises((ValueError,FileNotFoundError)):verify_run(self.run.path)

    def test_crash_during_publication_keeps_evidence_without_certifying(self):
        from unittest.mock import patch
        self.run.write('stages/unit.json',self.record)
        original=self.run.write
        def interrupted(name,value):
            if name=='complete.json':raise OSError('synthetic_crash')
            original(name,value)
        with patch.object(self.run,'write',side_effect=interrupted):
            with self.assertRaises(OSError):self.run.finish([self.record],{})
        self.assertTrue((self.run.path/'manifest.json').exists())
        self.assertTrue((self.run.path/'stages/unit.json').exists())
        with self.assertRaises((ValueError,FileNotFoundError)):verify_run(self.run.path)

    def test_stage_report_relationship_not_just_hashes(self):
        self.run.write('stages/unit.json',{**self.record,'seconds':1})
        with self.assertRaises(ValueError):self.run.finish([self.record],{})

    def test_changed_final_snapshot_refused(self):
        self.run.write('stages/unit.json',self.record)
        with self.assertRaises(ValueError):self.run.finish([self.record],{'final_fingerprints':{}})

    def test_path_escape_refused(self):
        for name in ('../escape.json','/absolute.json','stages/../../escape.json'):
            with self.assertRaises(ValueError):self.run.write(name,{})

    def test_duplicate_inventory_refused(self):
        with self.assertRaises(ValueError):RunEvidence(self.root,{},[self.spec,self.spec],scope='test')

    def test_finished_run_cannot_publish_more_files(self):
        self.publish()
        with self.assertRaises(ValueError):self.run.write('late.json',{})


if __name__=='__main__':unittest.main()
