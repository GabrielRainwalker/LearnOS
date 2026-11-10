"""Delivery-loss recovery through owned Edge and the actual Hermes/HTTPS path."""
import json
import time
import unittest
from contextlib import contextmanager
from tests.learning_os import ingestion_browser_checks as base
from tests.learning_os.ingestion_runtime_checks import WRONG


class SynchronizationBrowserTests(unittest.TestCase):
    # Reuse fixtures, not the previous test cases or a substitute agent loop.
    setUpClass=classmethod(base.IngestionBrowserTests.setUpClass.__func__)
    def setUp(self):
        base.IngestionBrowserTests.setUp(self)
        self.boundaries=[]
        original=self.runtime.gate
        @contextmanager
        def measured(*args):
            with original(*args) as gate:
                try:yield gate
                finally:self.boundaries.append({'denials':gate.denials,'failure_codes':list(gate.failures)})
        self.runtime.gate=measured
    def tearDown(self):
        state=self.session.snapshot() if self.session else None
        base.IngestionBrowserTests.tearDown(self)
        if (self.home/'browser-startup.json').exists():
            base.MEASUREMENTS[-1]['startup_failure']=json.loads((self.home/'browser-startup.json').read_text())
        if (self.home/'browser-sync.json').exists():
            base.MEASUREMENTS[-1]['browser_failure_state']=json.loads((self.home/'browser-sync.json').read_text())
        if self.session:
            base.MEASUREMENTS[-1].update(persisted_phase=state['phase'],
                persisted_hint=state['hint_level'],runtime_timings=self.runtime.last_envelope.get('timings',{}),
                public_receipt=self.session.progress()['last_receipt'],
                worker_error_type=self.runtime.last_envelope.get('error_type'),
                worker_error_location=self.runtime.last_envelope.get('error_location'),
                worker_accepted=self.runtime.last_envelope.get('accepted'),
                worker_guard_events=self.runtime.last_envelope.get('guard_events'),
                boundaries=self.boundaries,
                journal_statuses=[r[0] for r in self.session.journal.execute('SELECT status FROM requests ORDER BY rowid')])
    shutdown=base.IngestionBrowserTests.shutdown
    launch=base.IngestionBrowserTests.launch
    approved=base.IngestionBrowserTests.approved
    command=base.IngestionBrowserTests.command
    http=base.IngestionBrowserTests.http

    def test_A_committed_post_without_response_recovers(self):
        self.approved();self.launch();self.command('start')
        self.command('sync_submit',data=WRONG,hold='post')
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)),1)
        self.command('sync_replay')
        self.assertEqual(len(self.peer.calls),1)
        self.command('continue')
        self.command('inspect')

    def test_B_lost_refresh_response_recovers(self):
        self.approved();self.launch();self.command('start')
        self.command('sync_submit',data=WRONG,hold='refresh')
        self.command('continue');self.assertEqual(len(self.peer.calls),2)

    def test_C_continue_commit_without_delivery_shows_retry(self):
        self.approved();self.launch();self.command('start');self.command('submit',data=WRONG)
        initial=self.session.harness.state(self.session.session_id)['current_attempt']
        self.command('sync_submit',route='/api/continue')
        retry=self.session.harness.attempt(self.session.harness.state(self.session.session_id)['current_attempt'])
        self.assertEqual(retry['parent_id'],initial);self.assertEqual(retry['hint_level'],'H1')
        self.assertFalse(retry['unaided']);self.assertEqual(len(self.peer.calls),2)

    def test_D_delayed_actual_worker_pending_refresh_and_duplicate_click(self):
        def delayed(body):
            time.sleep(1);return 200,self.peer.valid_response(body)
        self.peer.responses=[delayed]
        # Retain the actual Hermes loop and production HTTP deadlines. Simulate
        # the measured pre-generation fingerprint wait, not a fake model loop.
        self.runtime.verify=lambda:time.sleep(6)
        self.approved();self.launch();self.command('start')
        self.command('sync_pending',data=WRONG)
        self.command('sync_reload_pending');self.command('continue')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)),2)

    def test_E_failed_operation_refresh_restart_never_regenerates(self):
        self.peer.responses=[(503,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})]
        self.approved();self.launch();self.command('start');self.command('submit',data=WRONG)
        self.command('reload',feedback='retida');identity=self.session.harness.state(self.session.session_id)['current_attempt']
        self.shutdown();self.launch();self.command('inspect')
        self.assertEqual(self.session.harness.state(self.session.session_id)['current_attempt'],identity)
        self.assertEqual(len(self.peer.calls),1)

    def test_F_repeated_wrong_after_h1_is_unsupported_without_more_hints(self):
        self.approved();self.launch();self.command('start');self.command('submit',data=WRONG)
        self.command('continue');self.command('submit',data=WRONG)
        self.command('reload',feedback='não possui intervenção');self.command('finish',expected='Lacuna sem intervenção')
        self.command('inspect')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.snapshot()['hint_level'],'H1')
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_G_refresh_after_commit_restart_and_incomplete_retry_identity(self):
        self.approved();self.launch();self.command('start');self.command('sync_submit',data=WRONG,hold='post')
        identity=self.session.harness.state(self.session.session_id)['current_attempt']
        self.command('reload',feedback='aceita');self.shutdown();self.launch();self.command('inspect')
        self.assertEqual(self.session.harness.state(self.session.session_id)['current_attempt'],identity)
        self.assertEqual(len(self.peer.calls),1)
        self.command('continue');self.command('finish',expected='Trabalho incompleto')
        self.assertEqual(len(self.peer.calls),2)
        self.assertEqual(self.session.harness.state(self.session.session_id)['slots'],{})

    def test_H_explicit_refusal_restores_ui_without_duplicate_submission(self):
        self.approved();self.launch();self.command('start');self.command('sync_refused',data=WRONG)
        self.assertEqual(self.peer.calls,[])
        self.command('submit',data=WRONG)
        self.assertEqual(len(self.peer.calls),1)


def main():
    import argparse
    from pathlib import Path
    p=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable','poppler'):
        p.add_argument('--'+name,required=True,type=Path)
    p.add_argument('--test',action='append');p.add_argument('--report',type=Path)
    args=p.parse_args();base.PATHS=args;base.MEASUREMENTS.clear()
    suite=(unittest.TestSuite(SynchronizationBrowserTests(n) for n in args.test) if args.test
           else unittest.defaultTestLoader.loadTestsFromTestCase(SynchronizationBrowserTests))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
        'browser_checks':sum(len(x['checks']) for x in base.MEASUREMENTS),'scenarios':base.MEASUREMENTS,
        'real_kimi_calls':0}
    if args.report:args.report.write_text(json.dumps(report))
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
