"""Sanitized primary and cleanup failures remain independently inspectable."""
import json
import unittest
from tests.learning_os.stage_worker import frames,record_exception


class StageDiagnosticTests(unittest.TestCase):
    def test_owned_process_probe_accepts_only_scoped_sanitized_metadata(self):
        import subprocess
        import tempfile
        from unittest.mock import patch
        from learning_os.surface.browser_owner import owned_process_roles
        rows=[{'pid':42,'parent':41,'image':'msedge.exe','role':'crashpad-handler'}]
        with tempfile.TemporaryDirectory(prefix='learning-os-owned-probe-') as home:
            with patch('learning_os.surface.browser_owner.subprocess.run',return_value=
                    subprocess.CompletedProcess([],0,json.dumps(rows),'PRIVATE_SENTINEL')) as child:
                self.assertEqual(owned_process_roles([42],home),rows)
            command=child.call_args.args[0][-1]
            self.assertIn('$wanted=@(42)',command);self.assertIn("-Filter ('ProcessId='+$_)",command)
            self.assertEqual(child.call_args.kwargs['timeout'],5)
            self.assertNotIn('PRIVATE_SENTINEL',json.dumps(frames(RuntimeError())))
            for bad in ([{'pid':43,'parent':41,'image':'msedge.exe','role':'utility'}],
                        [dict(rows[0],command_line='PRIVATE_SENTINEL')],
                        [dict(rows[0],role='PRIVATE_SENTINEL')]):
                with patch('learning_os.surface.browser_owner.subprocess.run',return_value=
                        subprocess.CompletedProcess([],0,json.dumps(bad),'')):
                    with self.assertRaises(ValueError):owned_process_roles([42],home)
            for bad in ([True],['42'],[-1]):
                with patch('learning_os.surface.browser_owner.subprocess.run',side_effect=AssertionError('must not spawn')):
                    with self.assertRaises(ValueError):owned_process_roles(bad,home)

    def test_browser_known_folders_are_distinct_and_entirely_disposable(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from learning_os.surface.browser_owner import isolated_browser_env
        with tempfile.TemporaryDirectory(prefix='learning-os-browser-env-') as home:
            root=Path(home).resolve()
            with patch.dict('os.environ',{'KIMI_API_KEY':'PRIVATE_SENTINEL','LOCALAPPDATA':'PRIVATE_SENTINEL'}):
                env=isolated_browser_env(root)
            self.assertNotIn('KIMI_API_KEY',env);self.assertNotIn('PRIVATE_SENTINEL',json.dumps(env))
            self.assertEqual(len({env[k] for k in ('USERPROFILE','APPDATA','LOCALAPPDATA','TEMP')}),4)
            self.assertEqual(env['TEMP'],env['TMP']);self.assertEqual(env['USERPROFILE'],env['HOME'])
            for key in ('USERPROFILE','HOME','APPDATA','LOCALAPPDATA','TEMP','TMP','HERMES_HOME'):
                self.assertTrue(Path(env[key]).is_relative_to(root));self.assertTrue(Path(env[key]).is_dir())

    def test_cleanup_preserves_primary_failure_and_both_safe_tracebacks(self):
        record={'id':'synthetic','outcome':'running'}
        try:raise AssertionError('SYNTHETIC_PRIVATE_SENTINEL')
        except AssertionError as error:record_exception(record,'failure',error)
        first=record['traceback']
        try:raise RuntimeError('SYNTHETIC_CREDENTIAL_SENTINEL')
        except RuntimeError as error:record_exception(record,'error',error)
        self.assertIs(record['traceback'],first);self.assertEqual(first['type'],'AssertionError')
        self.assertEqual(record['outcome'],'error')
        self.assertEqual([e['outcome'] for e in record['exceptions']],['failure','error'])
        self.assertTrue(all(e['traceback']['frames'] for e in record['exceptions']))
        self.assertNotIn('SENTINEL',json.dumps(record))

    def test_exception_group_retains_child_types_without_values_or_locals(self):
        error=ExceptionGroup('PRIVATE_MODEL_TEXT',[PermissionError('SECRET'),RuntimeError('GOLD')])
        result=frames(error)
        self.assertEqual([e['type'] for e in result['children']],['PermissionError','RuntimeError'])
        self.assertFalse(any(s in json.dumps(result) for s in ('PRIVATE_MODEL_TEXT','SECRET','GOLD')))

    def test_owned_browser_metrics_exclude_arbitrary_error_data(self):
        error=RuntimeError('PRIVATE_MODEL_TEXT');error.diagnostics={'closure_seconds':15.0,'owner_pid':123,
            'owned_pids_before_cleanup':[123],'signalled_members':[124],'stage':'closing_browser',
            'api_key':'SECRET','reasoning':'PRIVATE_MODEL_TEXT','root_exit':'GOLD'}
        result=frames(error)
        self.assertEqual(result['owned_browser']['owned_pids_before_cleanup'],[123])
        self.assertFalse(any(s in json.dumps(result) for s in ('PRIVATE_MODEL_TEXT','SECRET','GOLD','api_key','reasoning')))

    def test_startup_retains_child_handles_before_ready_is_delivered(self):
        import queue
        from unittest.mock import Mock
        from learning_os.surface.browser_owner import BrowserOwner
        owner=object.__new__(BrowserOwner);owner.events=queue.Queue();owner.job=Mock()
        owner.job.capture.side_effect=lambda:owner.events.put({'event':'ready'})
        self.assertEqual(owner.wait_event('ready',.5),{'event':'ready'})
        owner.job.capture.assert_called_once()

    def test_browser_startup_stage_is_fixed_and_does_not_copy_error_content(self):
        import queue
        from learning_os.surface.browser_owner import BrowserOwner
        for stage in ('launch','context','page','navigation','render','PRIVATE_SENTINEL'):
            owner=object.__new__(BrowserOwner);owner.events=queue.Queue()
            owner.events.put({'event':'failed','check':'driver_failure','type':'Error',
                              'stage':stage,'reasoning':'PRIVATE_SENTINEL'})
            with self.assertRaises(RuntimeError) as caught:owner.wait_event('ready',.5)
            data=frames(caught.exception)
            self.assertNotIn('PRIVATE_SENTINEL',json.dumps(data))
            self.assertEqual(data.get('owned_browser',{}).get('stage'),
                             None if stage=='PRIVATE_SENTINEL' else stage)
