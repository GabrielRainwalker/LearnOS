"""Delayed draft delivery must reconcile before the legacy driver asserts."""
import argparse
import json
import time
import unittest
from pathlib import Path
from tests.learning_os import session_browser_checks as legacy

PATHS=None
MEASUREMENTS=[]


class LegacySyncBrowserTests(unittest.TestCase):
    setUp=legacy.CompleteBrowserTests.setUp
    launch=legacy.CompleteBrowserTests.launch
    shutdown=legacy.CompleteBrowserTests.shutdown
    command=legacy.CompleteBrowserTests.command

    def test_denied_source_read_reconciles_without_start_and_recovers_read_only(self):
        self.command('reading')
        db=self.session.harness._store.db
        columns=[r[1] for r in db.execute('PRAGMA table_info(source_links)')]
        links=[tuple(r) for r in db.execute('SELECT * FROM source_links')]
        db.execute('DELETE FROM source_links')
        self.command('start_refused')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        self.assertEqual(self.peer.calls,[])
        # Restore only this deliberately damaged disposable fixture. Recovery
        # must be an explicit GET, never a repeated start or invented proof.
        db.executemany('INSERT INTO source_links('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+')',links)
        self.command('source_retry');self.command('reading')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        self.command('start')
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)),1)
        self.assertEqual(self.peer.calls,[])
        self.checks+=['denied_source_not_pending_forever','no_start_from_denied_source',
                      'explicit_read_only_source_recovery','one_attempt_after_separate_closure']

    def test_delayed_draft_delivery_waits_for_authoritative_commit_without_replay(self):
        self.command('start');before=self.session.harness.attempts(self.session.session_id)
        original=self.session.operate;calls=[]
        def delayed(identity,kind,raw=''):
            if kind=='draft':calls.append(identity);time.sleep(6)
            return original(identity,kind,raw)
        self.session.operate=delayed
        data={'production':'d = DELAYED_DRAFT','values':{'dhkl_nm':'0,2087'}}
        began=time.monotonic();self.command('save',data=data)
        self.assertGreaterEqual(time.monotonic()-began,6)
        self.assertEqual(len(calls),1);self.assertEqual(self.session.harness.attempts(self.session.session_id),before)
        self.assertEqual(self.session.harness.draft(self.session.session_id)['production'],data['production'])
        self.command('reload',production=data['production']);self.command('inspect')
        self.assertEqual(self.peer.calls,[])
        self.checks+=['delivery_deadline_crossed','one_draft_post','same_attempt','no_model_call']

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_generations':len(self.peer.calls)})


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+name,type=Path,required=True)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args();legacy.PATHS=PATHS
    suite=unittest.TestSuite(LegacySyncBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(LegacySyncBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    if not result.wasSuccessful() or result.skipped:raise SystemExit(1)


if __name__=='__main__':main()
