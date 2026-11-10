"""Cold-start regression for the existing real-loop forwarder termination test."""
import argparse
import json
import time
import unittest
from pathlib import Path
from tests.learning_os import smoke_runtime_checks as base


class SynchronizationRuntimeTests(unittest.TestCase):
    setUp=base.SmokeRuntimeTests.setUp
    tearDown=base.SmokeRuntimeTests.tearDown
    arm=base.SmokeRuntimeTests.arm
    submit=base.SmokeRuntimeTests.submit
    replace_runtime=base.SmokeRuntimeTests.replace_runtime
    assert_spent_restart=base.SmokeRuntimeTests.assert_spent_restart

    def test_slow_startup_does_not_replace_process_kill_with_header_timeout(self):
        # Simulate the measured pre-generation wait. Generation/forwarding still
        # uses the actual installed Hermes loop and original HTTPS implementation.
        self.runtime.verify=lambda:time.sleep(16)
        base.SmokeRuntimeTests.test_real_forwarder_process_termination_is_unresolved_and_not_replayed(self)


def main():
    p=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):p.add_argument('--'+name,required=True)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path)
    args=p.parse_args();base.RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    suite=(unittest.TestSuite(SynchronizationRuntimeTests(n) for n in args.test) if args.test
        else unittest.defaultTestLoader.loadTestsFromTestCase(SynchronizationRuntimeTests))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),
        'skips':len(result.skipped),'real_kimi_calls':0}
    if args.report:args.report.write_text(json.dumps(report),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
