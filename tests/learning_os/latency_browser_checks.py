"""Measured full browser workflows, real Hermes, full rehashes, local HTTPS only."""
import argparse
import json
import sys
import time
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from tests.learning_os import ingestion_browser_checks as base
from learning_os.surface import certification as cert

MEASUREMENTS=[]


class LatencyBrowserTests(unittest.TestCase):
    setUpClass=classmethod(base.IngestionBrowserTests.setUpClass.__func__)
    setUp=base.IngestionBrowserTests.setUp
    shutdown=base.IngestionBrowserTests.shutdown
    launch=base.IngestionBrowserTests.launch
    approved=base.IngestionBrowserTests.approved
    command=base.IngestionBrowserTests.command

    def timed_operation(self, kind):
        owner=self.coordinator.owner
        owner.send(json.dumps({'action':'latency','route':kind,'data':base.WRONG}))
        result=owner.wait_event('checked',100)
        self.checks+=result['checks']
        measured={'operation':kind,'browser':result['timings'],
            'supervisor':dict(self.session.last_timings),'runtime':dict(self.runtime.last_timings),
            'worker':dict(self.runtime.last_envelope.get('timings',{})),
            'forwarder':dict(self.runtime.last_forwarder_timings),'fingerprints':dict(self.runtime.last_verification)}
        self.assertEqual(measured['browser']['post_count'],1)
        for group in ('browser','supervisor','runtime','worker','forwarder','fingerprints'):
            self.assertTrue(all(type(x) in (int,float) and 0<=x<600 for x in measured[group].values()),group)
        self.assertGreaterEqual(measured['runtime']['total_seconds'],measured['runtime']['worker_process_seconds'])
        self.assertGreaterEqual(measured['worker']['harness_transaction_seconds'],measured['worker']['harness_commit_seconds'])
        self.assertIn('child_response_headers_seconds',measured['forwarder'])
        self.assertIn('child_response_validation_seconds',measured['forwarder'])
        return measured

    def workflow(self, sequential):
        a=SimpleNamespace(**vars(base.PATHS));a.core_python=Path(sys.executable)
        a.source_pdf=base.SOURCE;a.complete_session=True;a.ingestion=True;a.mock_scenario='normal'
        expected=cert.fingerprints(a)
        self.runtime.last_verification={}
        self.runtime.verify=lambda:cert.assert_unchanged(a,expected,timings=self.runtime.last_verification)
        def legacy(args,*,timings=None):
            start=time.perf_counter();result=cert._fingerprint_values(args,cert.digest_tree)
            if timings is not None:timings['total_seconds']=time.perf_counter()-start
            return result
        self.approved();self.launch();self.command('start')
        operations=[]
        with patch.object(cert,'fingerprints',legacy) if sequential else nullcontext():
            operations.append(self.timed_operation('attempt'))
            operations.append(self.timed_operation('continue'))
        self.command('inspect')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.runtime.calls,2)
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)),2)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})
        self.assertNotIn('verification_seconds',json.dumps(self.session.progress()))
        MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'real_provider_requests':0,
            'mock_generations':len(self.peer.calls),'operations':operations,'sequential_verification':sequential})

    def test_A_sequential_full_verification_baseline(self):self.workflow(True)

    def test_B_bounded_parallel_full_verification(self):self.workflow(False)


def main():
    p=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable','poppler'):
        p.add_argument('--'+name,required=True,type=Path)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path)
    args=p.parse_args();base.PATHS=args
    suite=unittest.TestSuite(LatencyBrowserTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(LatencyBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    value={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(x['checks']) for x in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if args.report:args.report.write_text(json.dumps(value,indent=2)+'\n')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
