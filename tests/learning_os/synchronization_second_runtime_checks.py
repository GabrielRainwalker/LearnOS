"""Second-grant fixture cold startup, real Hermes and synthetic HTTPS only."""
import argparse
import json
import time
import unittest
from pathlib import Path
from tests.learning_os import second_runtime_checks as base


class SynchronizationSecondRuntimeTests(unittest.TestCase):
    setUp=base.SecondRuntimeTests.setUp
    tearDown=base.SecondRuntimeTests.tearDown
    make_runtime=base.SecondRuntimeTests.make_runtime
    arm=base.SecondRuntimeTests.arm
    submit=base.SecondRuntimeTests.submit
    assert_spent=base.SecondRuntimeTests.assert_spent

    def test_cold_start_preserves_actual_kill_hold_identity_and_no_rearm(self):
        self.runtime.verify=lambda:time.sleep(16)
        base.SecondRuntimeTests.test_process_termination_keeps_hold_and_consumed_identity(self)


def main():
    p=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):p.add_argument('--'+name,required=True)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path)
    a=p.parse_args();base.RUNTIME=(a.hermes_source,a.hermes_python,a.hermes_site_packages)
    suite=(unittest.TestSuite(SynchronizationSecondRuntimeTests(n) for n in a.test) if a.test
        else unittest.defaultTestLoader.loadTestsFromTestCase(SynchronizationSecondRuntimeTests))
    r=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':r.testsRun,'failures':len(r.failures),'errors':len(r.errors),'skips':len(r.skipped),'real_kimi_calls':0}
    if a.report:a.report.write_text(json.dumps(report),encoding='utf-8')
    return 0 if r.wasSuccessful() and not r.skipped else 1


if __name__=='__main__':raise SystemExit(main())
