"""Rendezvous + timed test framework. Never replaces the actual Hermes loop."""
import argparse
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import threading
import time
import traceback
import unittest


def frames(error):
    result={'type': type(error).__name__, 'frames': [
        {'file': Path(frame.filename).name, 'line': frame.lineno, 'function': frame.name}
        for frame in traceback.extract_tb(error.__traceback__)]}
    if isinstance(error,BaseExceptionGroup):result['children']=[frames(child) for child in error.exceptions]
    diagnostic=getattr(error,'diagnostics',{})
    if type(diagnostic) is dict:
        safe={}
        for key in ('closure_seconds','startup_seconds','owner_pid'):
            value=diagnostic.get(key)
            if type(value) in (int,float) and value>=0:safe[key]=value
        for key in ('owned_pids_before_cleanup','signalled_members'):
            value=diagnostic.get(key)
            if type(value) is list and all(type(pid) is int and pid>0 for pid in value):safe[key]=value
        exits=diagnostic.get('owned_exit_codes')
        if type(exits) is list and all(type(row) is dict and set(row)=={'pid','exit_code'}
                and all(type(v) is int and v>=0 for v in row.values()) for row in exits):safe['owned_exit_codes']=exits
        roles=diagnostic.get('owned_process_roles')
        if type(roles) is list and all(type(row) is dict and set(row)=={'pid','parent','image','role'}
                and type(row['pid']) is int and row['pid']>0 and type(row['parent']) is int and row['parent']>=0
                and row['image'] in ('node.exe','msedge.exe','msedge_proxy.exe','crashpad_handler.exe','other')
                and row['role'] in ('browser_or_owner','crashpad-handler','gpu-process','renderer','utility','watcher','other')
                for row in roles):safe['owned_process_roles']=roles
        if diagnostic.get('stage') in ('starting','launch','context','page','navigation','render',
                                      *('startup_'+stage for stage in ('launch','context','page','navigation','render')),
                                      *('startup_error_'+stage for stage in ('launch','context','page','navigation','render')),
                                      'command_received','closing','closing_context','closing_browser','closed'):
            safe['stage']=diagnostic['stage']
        if safe:result['owned_browser']=safe
    return result


def record_exception(record,outcome,error):
    """A cleanup error must not replace a previously recorded root failure."""
    diagnostic=frames(error)
    record.setdefault('traceback',diagnostic)
    record.setdefault('exceptions',[]).append({'outcome':outcome,'traceback':diagnostic})
    record['outcome']=outcome


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument('spec', type=Path)
    args = cli.parse_args()
    # No target import or descendant can run before Job assignment succeeds.
    if sys.stdin.readline() != 'RUN\n':
        return 2
    spec = json.loads(args.spec.read_text())
    report, events, lock = {'tests': [], 'processes': []}, [], threading.RLock()
    if spec.get('run_id'):report['run_id']=spec['run_id']
    original_popen = subprocess.Popen
    class MeasuredProcess(original_popen):
        def __init__(self, command, *args, **kwargs):
            started = time.monotonic()
            self.measurement = {'kind': 'starting_child', 'started': started}
            super().__init__(command, *args, **kwargs)
            label = next((Path(str(value)).name for value in command if str(value).endswith(('.py', '_checks'))), 'test_child')
            self.measurement = {'kind': label, 'pid': self.pid, 'started': started}
            with lock: events.append(self.measurement)
            persist()
        def wait(self, *args, **kwargs):
            try:
                return super().wait(*args, **kwargs)
            except subprocess.TimeoutExpired:
                self.measurement['timeout'] = True
                raise
            finally:
                if self.returncode is not None:
                    self.measurement.update(exit_code=self.returncode, seconds=round(time.monotonic()-self.measurement['started'], 6))
                    persist()
        def communicate(self, *args, **kwargs):
            try:
                return super().communicate(*args, **kwargs)
            except subprocess.TimeoutExpired:
                self.measurement['timeout'] = True
                raise
    subprocess.Popen = MeasuredProcess
    def persist():
        with lock:
            report['processes'] = [{k: v for k, v in row.items() if k != 'started'} for row in events]
            path = Path(spec['telemetry'])
            temporary = path.with_suffix('.tmp')
            temporary.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
            temporary.replace(path)
    class Result(unittest.TextTestResult):
        def _exc_info_to_string(self, error, test):
            return json.dumps(frames(error[1]))
        def startTest(self, test):
            super().startTest(test)
            self.started = time.monotonic()
            identity = test.id()
            if identity.startswith('__main__.'):
                identity = spec.get('module', '__main__') + identity[len('__main__'):]
            self.record = {'id': identity, 'outcome': 'running'}
            report['tests'].append(self.record)
            persist()
        def stopTest(self, test):
            self.record['seconds'] = round(time.monotonic()-self.started, 6)
            runtime = getattr(test, 'runtime', None)
            envelope = getattr(runtime, 'last_envelope', {})
            timings = envelope.get('timings', {})
            self.record['runtime_timings'] = {k: v for k, v in timings.items()
                if k in ('prepare_seconds', 'agent_init_seconds', 'conversation_seconds')
                and type(v) in (int, float) and 0 <= v < 1000}
            diagnostic = getattr(runtime, 'last_forwarder', {})
            from learning_os.surface.smoke_diagnostics import safe_forwarder_diagnostics
            self.record['forwarder'] = safe_forwarder_diagnostics(diagnostic)
            if hasattr(test, 'evidence'):
                self.record['resource_owner_proof'] = test.evidence
            persist()
            super().stopTest(test)
        def addSuccess(self, test):
            self.record['outcome'] = 'passed'
            super().addSuccess(test)
        def addFailure(self, test, error):
            owner=getattr(test,'coordinator',None)
            if owner and getattr(owner,'diagnostics',None):
                self.record['owned_browser_failures']=owner.diagnostics
            record_exception(self.record,'failure',error[1])
            # No raw assertion message, arguments, exception value or locals.
            self.failures.append((test, json.dumps(self.record['traceback'])))
        def addError(self, test, error):
            owner=getattr(test,'coordinator',None)
            if owner and getattr(owner,'diagnostics',None):
                self.record['owned_browser_failures']=owner.diagnostics
            record_exception(self.record,'error',error[1])
            self.errors.append((test, json.dumps(self.record['traceback'])))
        def addSkip(self, test, reason):
            self.record['outcome'] = 'skipped'
            self.skipped.append((test, 'skip_refused'))
        def addExpectedFailure(self, test, error):
            self.record['outcome'] = 'expected_failure_refused'
            super().addExpectedFailure(test, error)
        def addUnexpectedSuccess(self, test):
            self.record['outcome'] = 'unexpected_success_refused'
            super().addUnexpectedSuccess(test)
        def addSubTest(self, test, subtest, error):
            if error is not None: self.record['outcome'] = 'subtest_failure'
            super().addSubTest(test, subtest, error)
    original_runner = unittest.TextTestRunner
    class Runner(original_runner):
        def __init__(self, *args, **kwargs):
            kwargs['resultclass'] = Result
            super().__init__(*args, **kwargs)
    unittest.TextTestRunner = Runner
    started = time.monotonic()
    code = 1
    try:
        if spec['kind'] == 'unittest':
            suite = unittest.defaultTestLoader.loadTestsFromNames(spec['modules'])
            result = Runner(verbosity=2).run(suite)
            code = 0 if result.wasSuccessful() and not result.skipped else 1
        elif spec['kind'] == 'module':
            sys.argv = [spec['module'], *spec['arguments']]
            try:
                runpy.run_module(spec['module'], run_name='__main__')
                code = 0
            except SystemExit as error:
                code = error.code or 0
        elif spec['kind'] == 'browser':
            from types import SimpleNamespace
            arguments = SimpleNamespace(**{k: Path(v) for k, v in spec['paths'].items()})
            if spec['browser_kind'] == 'original':
                from tests.learning_os.surface_browser_runner import run_browser
                value = run_browser(arguments.hermes_source, arguments.hermes_python, arguments.hermes_site_packages,
                    arguments.browser_node, arguments.browser_node_modules, arguments.browser_executable)
            else:
                from learning_os.surface.live_certification import browser_checks
                value = browser_checks(arguments)
            Path(spec['result']).write_text(json.dumps(value), encoding='utf-8')
            code = 0
        else:
            raise RuntimeError('unknown_offline_stage')
    except BaseException as error:
        report['error'] = frames(error)
        if hasattr(error, 'diagnostics'):
            diag = error.diagnostics
            report['browser_failure'] = {k: diag[k] for k in ('phase','script','exit_code','timeout_seconds','elapsed_seconds') if k in diag}
        code = 1
    finally:
        report.update(exit_code=code, seconds=round(time.monotonic()-started, 6))
        persist()
    return code


if __name__ == '__main__':
    raise SystemExit(main())
