"""Full-content verification and private timing must preserve admission/rollback."""
import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from learning_os.surface import certification as cert
from learning_os.surface.latency import measure
from learning_os.surface.session import InstalledRuntime, SurfaceSession
from learning_os.surface.model_gate import RequestGate
from learning_os.surface.kimi_forwarder import _offline_trace
from learning_os.harness.store import Store


class LatencyTests(unittest.TestCase):
    def test_synthetic_install_clock_runs_real_price_and_expiry_predicate(self):
        from learning_os.surface import smoke_authorization as auth
        from learning_os.surface.usage import ForwardingError
        from tests.learning_os.offline_clock import bind_synthetic_price_clock, NOW
        original=auth.billing_preflight
        with patch.object(auth,'billing_preflight',original):
            bind_synthetic_price_clock()
            self.assertEqual(auth.billing_preflight(2166,acknowledged=True),44070)
            with self.assertRaises(ForwardingError):
                auth.billing_preflight(2166,acknowledged=True,clock=lambda:NOW+8*86400)
            with self.assertRaises(ForwardingError):
                auth.billing_preflight(2561,acknowledged=True)
        self.assertIs(auth.billing_preflight,original)

    def test_mock_price_clock_is_forbidden_with_real_authority(self):
        from learning_os.surface.smoke_transport import SmokeRuntime, _SmokePermit
        from learning_os.surface.kimi_forwarder import _mock_billing_options
        from learning_os.surface.usage import ForwardingError
        from types import SimpleNamespace
        with self.assertRaises(ForwardingError):
            SmokeRuntime('unused','unused','unused','unused',_SmokePermit({}),clock=lambda:1)
        with self.assertRaises(ForwardingError):
            _mock_billing_options({'mode':'smoke_real','offline_price_time':1},SimpleNamespace(mock=False))

    def test_mock_price_clock_still_expires_in_child_preflight(self):
        from learning_os.surface.kimi_forwarder import _mock_billing_options
        from learning_os.surface.smoke_authorization import billing_preflight
        from learning_os.surface.usage import ForwardingError
        from tests.learning_os.offline_clock import NOW
        from types import SimpleNamespace
        options=_mock_billing_options({'mode':'smoke_mock','offline_price_time':NOW+8*86400},SimpleNamespace(mock=True))
        with self.assertRaises(ForwardingError) as error:billing_preflight(2166,acknowledged=True,**options)
        self.assertEqual(error.exception.code,'pricing_review_expired')

    def test_mock_price_clock_requires_guard_and_numeric_finite_value(self):
        from learning_os.surface.kimi_forwarder import _mock_billing_options
        from learning_os.surface.usage import ForwardingError
        from types import SimpleNamespace
        for value in (True,'synthetic',float('nan'),float('inf'),-1):
            with self.assertRaises(ForwardingError):
                _mock_billing_options({'mode':'smoke_mock','offline_price_time':value},SimpleNamespace(mock=True))
        with self.assertRaises(ForwardingError):
            _mock_billing_options({'mode':'smoke_mock','offline_price_time':1},None)

    def test_production_price_expiry_remains_enforced(self):
        from learning_os.surface.smoke_authorization import billing_preflight
        from learning_os.surface.usage import ForwardingError
        from tests.learning_os.offline_clock import NOW
        self.assertEqual(billing_preflight(2166,acknowledged=True,clock=lambda:NOW),44070)
        with self.assertRaises(ForwardingError) as error:
            billing_preflight(2166,acknowledged=True,clock=lambda:NOW+8*86400)
        self.assertEqual(error.exception.code,'pricing_review_expired')

    def test_offline_fixture_does_not_hide_explicit_expired_clock(self):
        from tests.learning_os.test_smoke import billing_preflight
        from learning_os.surface.usage import ForwardingError
        from tests.learning_os.offline_clock import NOW
        self.assertEqual(billing_preflight(2166,acknowledged=True),44070)
        with self.assertRaises(ForwardingError):
            billing_preflight(2166,acknowledged=True,clock=lambda:NOW+8*86400)

    def test_measurement_is_numeric(self):
        values={}
        with measure(values,'elapsed_seconds'): pass
        self.assertIsInstance(values['elapsed_seconds'],float)
        self.assertGreaterEqual(values['elapsed_seconds'],0)

    def test_measurement_preserves_failure(self):
        values={}
        with self.assertRaisesRegex(ValueError,'fixed'):
            with measure(values,'elapsed_seconds'): raise ValueError('fixed')
        self.assertEqual(set(values),{'elapsed_seconds'})

    def test_parallel_hashes_equal_sequential_hashes(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp);(p/'a.py').write_text('synthetic');(p/'b.py').write_text('second')
            def values(args, tree): return {'first':tree(p,{'.py'}),'second':tree(p,{'.py'})}
            with patch.object(cert,'_fingerprint_values',values):
                timings={};actual=cert.fingerprints(None,timings=timings)
                self.assertEqual(actual,values(None,cert.digest_tree))
            self.assertEqual(set(timings),{'first_seconds','second_seconds','total_seconds'})
            self.assertTrue(all(isinstance(x,float) and x>=0 for x in timings.values()))

    def test_file_io_concurrency_is_bounded_and_joined(self):
        barrier=threading.Barrier(4);lock=threading.Lock();active=peak=done=0
        def digest(*args,**kwargs):
            nonlocal active,peak,done
            with lock: active+=1;peak=max(peak,active)
            barrier.wait(5)
            with lock: active-=1;done+=1
            return 'synthetic'
        def values(args,tree):return {str(i):tree(None,None) for i in range(8)}
        with patch.object(cert,'digest_tree',digest),patch.object(cert,'_fingerprint_values',values):
            self.assertEqual(len(cert.fingerprints(None)),8)
        self.assertEqual((peak,active,done),(4,0,8))

    def test_same_size_restored_timestamp_change_is_detected(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)/'code.py';p.write_bytes(b'first');stamp=p.stat()
            def values(args,tree):return {'app':tree(Path(temp),{'.py'})}
            with patch.object(cert,'_fingerprint_values',values):
                old=cert.fingerprints(None);p.write_bytes(b'other');os.utime(p,ns=(stamp.st_atime_ns,stamp.st_mtime_ns))
                self.assertNotEqual(cert.fingerprints(None),old)

    def test_failed_hash_joins_other_jobs_and_never_returns_a_result(self):
        finished=threading.Event()
        def digest(root,*args):
            if root=='fail':raise PermissionError('fixed')
            time.sleep(.02);finished.set();return 'synthetic'
        def values(args,tree):return {'first':tree('fail',None),'second':tree('slow',None)}
        with patch.object(cert,'digest_tree',digest),patch.object(cert,'_fingerprint_values',values):
            with self.assertRaises(PermissionError):cert.fingerprints(None)
        self.assertTrue(finished.is_set())

    def test_path_escape_still_denied(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp);(p/'inside').mkdir();(p/'outside.py').write_text('synthetic')
            def values(args,tree):return {'app':tree(p/'inside',{'.py'},directories=[str(p/'outside.py')])}
            with patch.object(cert,'_fingerprint_values',values):
                with self.assertRaises((RuntimeError,ValueError)):cert.fingerprints(None)

    def test_verification_failure_prevents_worker_creation(self):
        runtime=InstalledRuntime('unused','unused','unused');runtime.invoke_worker=Mock()
        runtime.verify=Mock(side_effect=RuntimeError('fixed'))
        with self.assertRaises(RuntimeError):runtime.run('unused','s','r',{})
        runtime.invoke_worker.assert_not_called();self.assertEqual(runtime.calls,0)
        self.assertIn('verification_seconds',runtime.last_timings)

    def test_sqlite_timing_does_not_commit_failed_transaction(self):
        with tempfile.TemporaryDirectory() as temp:
            store=Store(Path(temp)/'core.db')
            try:
                with self.assertRaises(ValueError):
                    with store.transaction() as db:
                        db.execute('CREATE TABLE latency_probe(value)');raise ValueError('fixed')
                self.assertIsNone(store.db.execute("SELECT 1 FROM sqlite_master WHERE name='latency_probe'").fetchone())
                self.assertEqual(store.transactions,1);self.assertGreaterEqual(store.transaction_seconds,0)
            finally:store.close()

    def test_gate_metrics_do_not_restore_consumed_admission(self):
        body={'model':'synthetic'}
        with RequestGate(body,responses=[{'synthetic':True}],budget=1) as gate:
            self.assertIsInstance(gate.admit(body,gate.token),dict)
            with self.assertRaises(PermissionError):gate.admit(body,gate.token)
            self.assertEqual(len(gate.calls),1);self.assertEqual(gate.denials,1)
            self.assertIn('admission_seconds',gate.timings)

    def test_http_trace_never_reads_private_info(self):
        class Private:
            def __repr__(self):raise AssertionError('private data inspected')
        values={};trace=_offline_trace(values)
        trace('connection.connect_tcp.started',Private());trace('connection.connect_tcp.complete',Private())
        trace('forged.private.complete',Private())
        self.assertEqual(set(values),{'connect_seconds'})

    def test_private_timings_are_not_public_progress(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp);s=SurfaceSession(p/'core.db',p/'surface.db',InstalledRuntime('unused','unused','unused'))
            try:
                s.last_timings={'PRIVATE_TIMING_SENTINEL':1.0}
                self.assertNotIn('PRIVATE_TIMING_SENTINEL',str(s.snapshot()))
            finally:s.close()

    def test_measurements_cannot_replace_fingerprint_comparison(self):
        with patch.object(cert,'fingerprints',return_value={'app':'changed'}):
            with self.assertRaises(RuntimeError):cert.assert_unchanged(None,{'app':'old'},timings={})
