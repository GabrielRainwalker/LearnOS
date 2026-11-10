"""Exhaustive offline stages, one snapshot, no activation capability.

The 600-second suite cap is retained for each deterministic partition. Production
request/agent/worker deadlines and every mandatory test are unchanged.
"""
import hashlib
import ast
import importlib
import json
from pathlib import Path
import subprocess
import tempfile
import time
import unittest

from learning_os.surface.certification import (fingerprints,digest_tree,assert_unchanged,CertificationError,
    APPLICATION_SUFFIXES,APPLICATION_DIRECTORIES)
from learning_os.surface.projection import PROJECT, PIN
from learning_os.surface.session import isolated_env
from learning_os.surface.process_tree import Job, file_owners

UNITS = ['test_authorization', 'test_surface', 'test_surface_activation', 'test_browser_runner',
    'test_live_usage', 'test_live_transport', 'test_smoke', 'test_response_validation',
    'test_second_smoke', 'test_third_smoke', 'test_instruction_selection', 'test_offline_stages']
RUNTIMES = [('surface_runtime_checks', 'ActualRuntimeTests', 21),
    ('live_runtime_checks', 'ForwardingRuntimeTests', 26), ('smoke_runtime_checks', 'SmokeRuntimeTests', 57),
    ('second_runtime_checks', 'SecondRuntimeTests', 19), ('third_runtime_checks', 'ThirdRuntimeTests', 59)]
SESSION_UNITS=['test_session_sources','test_complete_session','test_session_surface','test_session_launcher']
SESSION_RUNTIMES=[('session_runtime_checks','CompleteSessionRuntimeTests',12),
                  ('session_browser_checks','CompleteBrowserTests',17)]
INGESTION_UNITS=['test_ingestion_storage','test_ingestion','test_ingestion_activation','test_synchronization','test_latency']
INGESTION_RUNTIMES=[('ingestion_runtime_checks','IngestionRuntimeTests',8),
                    ('ingestion_browser_checks','IngestionBrowserTests',8),
                    ('synchronization_runtime_checks','SynchronizationRuntimeTests',1),
                    ('synchronization_second_runtime_checks','SynchronizationSecondRuntimeTests',1),
                    ('synchronization_browser_checks','SynchronizationBrowserTests',8),
                    ('latency_browser_checks','LatencyBrowserTests',2)]


def inventory(*, complete=False, ingestion=False):
    result = {}
    for module in UNITS+(SESSION_UNITS if complete else [])+(INGESTION_UNITS if ingestion else []):
        suite = unittest.defaultTestLoader.loadTestsFromName('tests.learning_os.' + module)
        def flatten(s):
            for item in s:
                if isinstance(item, unittest.TestSuite): yield from flatten(item)
                else: yield item.id()
        result[module] = list(flatten(suite))
    for module, name, count in RUNTIMES+(SESSION_RUNTIMES if complete else [])+(INGESTION_RUNTIMES if ingestion else []):
        cls = getattr(importlib.import_module('tests.learning_os.' + module), name)
        methods = unittest.defaultTestLoader.getTestCaseNames(cls)
        if len(methods) != count:
            raise RuntimeError('mandatory_runtime_inventory_changed')
        result[module] = [f'tests.learning_os.{module}.{name}.{method}' for method in methods]
    if len({identity for values in result.values() for identity in values}) != sum(map(len, result.values())):
        raise RuntimeError('duplicate_mandatory_test')
    return result


def validate_stage(spec, evidence):
    if spec.get('run_id') and (evidence.get('run_id')!=spec['run_id']
            or evidence.get('telemetry',{}).get('run_id')!=spec['run_id']):
        raise RuntimeError('stage_execution_identity_mismatch')
    if spec.get('snapshot') and evidence.get('snapshot') != spec['snapshot']:
        raise RuntimeError('stage_fingerprint_mismatch')
    if (evidence.get('exit_code') != 0 or evidence.get('timeout') or 'cleanup_error' in evidence
            or evidence.get('remaining_pids') != [] or not evidence.get('scratch_removed')
            or any(k in evidence for k in ('unexpected_descendants','infrastructure_error','join_error','handle_error'))):
        raise RuntimeError('stage_process_failed')
    rows = evidence.get('telemetry', {}).get('tests', [])
    expected = spec.get('expected', [])
    if [r.get('id') for r in rows] != expected or any(r.get('outcome') != 'passed' for r in rows):
        raise RuntimeError('mandatory_stage_tests_incomplete')
    if spec['kind'] != 'unittest' and not evidence.get('result'):
        raise RuntimeError('mandatory_stage_report_missing')
    if spec.get('baseline'):
        result = evidence['result']
        if (result.get('core_adapter_unit_tests') != 38 or result.get('hermes_boundary_tests') != 8
                or not result.get('offline_tests_passed') or result.get('core_skips') or result.get('runtime_skips')
                or result.get('unexpected_guard_events')):
            raise RuntimeError('original_46_not_reproduced')
        tree = ast.parse((PROJECT/'tests/learning_os/runtime_checks.py').read_text())
        boundary = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name=='InstalledHermesTests')
        names = sorted(node.name for node in boundary.body if isinstance(node, ast.FunctionDef) and node.name.startswith('test_'))
        rows = result.get('per_test', [])
        if len(names) != 8 or [row['id'].rsplit('.',1)[-1] for row in rows] != names:
            raise RuntimeError('original_boundary_inventory_incomplete')
    elif spec['kind'] == 'module':
        result = evidence['result']
        count = result.get('tests', result.get('surface_runtime_tests', result.get('gate_a_runtime_tests')))
        if type(count) is not int or count != len(expected):
            raise RuntimeError('stage_report_count_mismatch')
        if any(type(result.get(k)) is not int or result[k] != 0 for k in ('failures','errors','skips')):
            raise RuntimeError('stage_report_failure_or_skip')


def run_stage(args, spec, directory, *, timeout=600):
    """Root failure retained; Job drains descendants before scratch cleanup."""
    started = time.monotonic()
    temporary = tempfile.TemporaryDirectory(prefix='learning-os-stage-')
    home = Path(temporary.name)
    spec = {**spec, 'telemetry': str(home/'telemetry.json'), 'result': str(home/'result.json')}
    if 'arguments' in spec: spec['arguments'] = list(spec['arguments'])
    if spec.get('baseline'):
        spec['arguments'] += ['--report', spec['result']]
    elif spec['kind'] == 'module':
        spec['arguments'] += ['--report', spec['result']]
    path = home/'spec.json'
    path.write_text(json.dumps(spec), encoding='utf-8')
    evidence = {'name': spec['name'], 'snapshot': spec.get('snapshot'), 'exit_code': None, 'timeout': False, 'remaining_pids': None}
    if spec.get('run_id'):evidence['run_id']=spec['run_id']
    child = job = None
    try:
        job = Job()
        child = subprocess.Popen([str(args.core_python), '-B', '-X', 'utf8', '-m',
            'tests.learning_os.stage_worker', str(path)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, encoding='utf-8', cwd=PROJECT, env=isolated_env(home))
        job.assign(child)
        evidence['pid'] = child.pid
        try:
            stdout, stderr = child.communicate('RUN\n', timeout=timeout)
        except subprocess.TimeoutExpired as error:
            evidence.update(timeout=True, timeout_seconds=timeout, primary_error='TimeoutExpired',
                            traceback=trace_frames(error), pids_before_termination=job.pids())
            owners = []
            for db in list(home.rglob('*.db'))[:32]:
                owners.append({'file': db.name, 'pids': file_owners(db)})
            evidence['resource_owners_before_termination'] = owners
            job.terminate()
            stdout, stderr = child.communicate(timeout=15)
        try: job.join()
        except RuntimeError:
            evidence['descendants_after_parent_exit'] = job.pids()
            job.terminate()
            evidence['unexpected_descendants'] = True
            job.join()
        evidence.update(exit_code=child.returncode, remaining_pids=job.pids(),
                        stdout_sha256=hashlib.sha256(stdout.encode()).hexdigest(),
                        stderr_sha256=hashlib.sha256(stderr.encode()).hexdigest())
        if Path(spec['telemetry']).exists():
            evidence['telemetry'] = json.loads(Path(spec['telemetry']).read_text())
        if Path(spec['result']).exists():
            evidence['result'] = json.loads(Path(spec['result']).read_text())
    except BaseException as error:
        evidence['infrastructure_error'] = trace_frames(error)
    finally:
        # Always release owned descendants/handles BEFORE any directory delete.
        if job:
            try:
                if job.pids(): job.terminate()
                job.join()
                evidence['remaining_pids'] = job.pids()
            except BaseException as error:
                evidence['join_error'] = trace_frames(error)
            finally: job.close()
        if child:
            try:
                if child.poll() is None:
                    child.kill()
                child.wait(15)
                for stream in (child.stdin, child.stdout, child.stderr):
                    if stream and not stream.closed: stream.close()
                child._handle.Close()
            except BaseException as error:
                evidence['handle_error'] = trace_frames(error)
        try: temporary.cleanup()
        except BaseException as error: evidence['cleanup_error'] = trace_frames(error)
        evidence['scratch_removed'] = not home.exists()
        evidence['seconds'] = round(time.monotonic()-started, 6)
        with (directory/(spec['name']+'.json')).open('x' if spec.get('run_id') else 'w',encoding='utf-8',newline='\n') as stream:
            stream.write(json.dumps(evidence, indent=2)+'\n')
    validate_stage(spec, evidence)
    return evidence


def trace_frames(error):
    from tests.learning_os.stage_worker import frames
    return frames(error)


def stage_plan(args, selected, *, complete=False):
    ingestion=getattr(args,'ingestion',False)
    common = ['--hermes-source', str(args.hermes_source), '--hermes-python', str(args.hermes_python),
              '--hermes-site-packages', str(args.hermes_site_packages)]
    # Baseline's isolated 8 tests retain their existing guard and 120s deadline.
    core = unittest.defaultTestLoader.loadTestsFromNames(['tests.learning_os.test_harness','tests.learning_os.test_adapter'])
    expected = [test.id() for suite in core for case in suite for test in case]
    yield {'name': 'original', 'kind': 'module', 'module': 'tests.learning_os.run_offline',
           'arguments': list(common), 'expected': expected, 'baseline': True}
    for module in UNITS+(SESSION_UNITS if complete else [])+(INGESTION_UNITS if ingestion else []):
        yield {'name': module, 'kind': 'unittest', 'modules': ['tests.learning_os.'+module], 'expected': selected[module]}
    for module, _, _ in RUNTIMES+(SESSION_RUNTIMES if complete else [])+(INGESTION_RUNTIMES if ingestion else []):
        # Each new delivery/restart scenario gets an independent process tree.
        # Existing partitions and their deadlines/inventories remain identical.
        size=1 if module in ('synchronization_browser_checks','latency_browser_checks') else 5
        for start in range(0, len(selected[module]), size):
            ids = selected[module][start:start+size]
            tests = [part for identity in ids for part in ('--test', identity.rsplit('.',1)[1])]
            browser_args=[]
            if module in ('session_browser_checks','ingestion_browser_checks','synchronization_browser_checks','latency_browser_checks'):
                browser_args=[part for name in ('browser_node','browser_node_modules','browser_executable')
                              for part in ('--'+name.replace('_','-'),str(getattr(args,name)))]
                if module in ('ingestion_browser_checks','synchronization_browser_checks','latency_browser_checks'): browser_args+=['--poppler',str(args.poppler)]
            yield {'name': module+'_'+str(start//size+1).zfill(2), 'kind': 'module',
                   'module': 'tests.learning_os.'+module, 'arguments': [*common,*browser_args,*tests], 'expected': ids}
    paths = {name: str(getattr(args, name)) for name in ('hermes_source','hermes_python','hermes_site_packages',
                                                      'browser_node','browser_node_modules','browser_executable')}
    for kind in ('original','forwarded'):
        yield {'name': 'browser_'+kind, 'kind': 'browser', 'browser_kind': kind, 'paths': paths, 'expected': []}


def certify_stages(args, directory, progress, *, complete=False):
    selected = inventory(complete=complete,ingestion=getattr(args,'ingestion',False))
    before = fingerprints(args)
    report = {'fingerprints': before, 'inventory': selected, 'stages': [], 'offline_passed': False,
              'real_kimi_calls': 0, 'real_profile_access': False, 'live_activation_permitted': False,
              'fourth_grant_permitted': False,'complete_session':complete}
    # Every stage rehashes application contents. Runtime/dependency content is
    # rehashed at both aggregate boundaries; any metadata drift during execution
    # also fails, even if reverted before the final content check.
    stamp = snapshot_metadata(args)
    binding = hashlib.sha256(json.dumps(before,sort_keys=True).encode()).hexdigest()
    for spec in stage_plan(args, selected,complete=complete):
        spec['snapshot'] = binding
        check_snapshot(args, before, stamp)
        print('OFFLINE STAGE '+spec['name'], flush=True)
        try: evidence = run_stage(args, spec, directory)
        except BaseException as error:
            failed = directory/(spec['name']+'.json')
            if failed.exists(): report['stages'].append(json.loads(failed.read_text()))
            report['failure'] = trace_frames(error)
            progress(report)
            raise CertificationError(report) from error
        report['stages'].append(evidence)
        check_snapshot(args, before, stamp)
        progress(report)
        print('COMPLETED '+spec['name']+' '+str(evidence['seconds'])+'s', flush=True)
    assert_unchanged(args, before)
    validate_aggregate(report, args,complete=complete)
    counts = {name: {'tests':len(ids),'failures':0,'errors':0,'skips':0} for name,ids in selected.items()}
    counts['original'] = {'tests':46,'failures':0,'errors':0,'skips':0}
    session_browser=sum(s['result']['browser_checks'] for s in report['stages'] if s['name'].startswith('session_browser_checks_'))
    ingestion_browser=sum(s['result']['browser_checks'] for s in report['stages'] if s['name'].startswith('ingestion_browser_checks_'))
    synchronization_browser=sum(s['result']['browser_checks'] for s in report['stages'] if s['name'].startswith('synchronization_browser_checks_'))
    latency_browser=sum(s['result']['browser_checks'] for s in report['stages'] if s['name'].startswith('latency_browser_checks_'))
    report.update(offline_passed=True, model_input_isolation='passed', learner_output_isolation='passed',
                  final_fingerprints=before, final_content_fingerprints_matched=True,
                  suites=counts, python_tests=sum(row['tests'] for row in counts.values()),
                  original_browser_renderer_checks=126,session_browser_checks=session_browser,
                  ingestion_browser_checks=ingestion_browser,synchronization_browser_checks=synchronization_browser,
                  latency_browser_checks=latency_browser,
                  browser_renderer_checks=126+session_browser+ingestion_browser+synchronization_browser+latency_browser)
    progress(report)
    return report


def snapshot_metadata(args):
    roots = [args.hermes_source, args.hermes_site_packages, Path(args.hermes_python).parent,
             Path(args.core_python).parent, args.browser_node_modules, args.browser_executable, args.browser_node]
    if getattr(args,'ingestion',False):roots += [args.source_pdf,Path(args.poppler).parent]
    if getattr(args,'app_release',False):
        from learning_os.app.browser_integrity import browser_runtime_roots
        root,selected=browser_runtime_roots(args.browser_executable)
        roots += [root/name for name in selected]
    # Restrict runtime source to code directories, never the sibling profile.
    selected = []
    for root in roots:
        root = Path(root)
        if root == Path(args.hermes_source):
            selected += [root/name for name in ('agent','hermes_cli','tools','providers','plugins','__pycache__')]
            selected += list(root.glob('*.py'))
        else: selected.append(root)
    result = {}
    suffixes={'.py','.pyc','.pyd','.dll','.exe','.pem','.js','.json','.yaml','.pdf'}
    if getattr(args,'app_release',False):
        from learning_os.app.browser_integrity import RUNTIME_SUFFIXES
        suffixes|={'.tcl','.tk','.tm','.enc'}|RUNTIME_SUFFIXES
    for root in selected:
        paths = [root] if root.is_file() else root.rglob('*')
        for path in paths:
            if path.is_file() and path.suffix.lower() in suffixes:
                stat = path.stat()
                result[str(path)] = (stat.st_size, stat.st_mtime_ns, stat.st_ino)
    import tzdata
    for path in (Path(tzdata.__file__).parent/'zoneinfo').rglob('*'):
        if path.is_file():
            stat = path.stat()
            result[str(path)] = (stat.st_size, stat.st_mtime_ns, stat.st_ino)
    return result


def check_snapshot(args, before, stamp):
    from learning_os.surface.projection import verify_skills
    verify_skills()
    from learning_os.harness.evidence import load_package,MANIFEST
    package=load_package()
    if (package['package_hash']!=before.get('source_package',package['package_hash']) or
            hashlib.sha256(MANIFEST.read_bytes()).hexdigest()!=before.get('source_manifest',hashlib.sha256(MANIFEST.read_bytes()).hexdigest())):
        raise RuntimeError('stage_source_snapshot_changed')
    app = digest_tree(PROJECT,APPLICATION_SUFFIXES,directories=APPLICATION_DIRECTORIES)
    if app != before['application'] or snapshot_metadata(args) != stamp:
        raise RuntimeError('stage_snapshot_changed')


def validate_aggregate(report, args, *, complete=False):
    if report['inventory'] != inventory(complete=complete,ingestion=getattr(args,'ingestion',False)) or report['fingerprints'].get('hermes_commit') != PIN:
        raise RuntimeError('mandatory_inventory_or_commit_mismatch')
    planned = list(stage_plan(args, report['inventory'],complete=complete))
    if [s['name'] for s in report['stages']] != [s['name'] for s in planned]:
        raise RuntimeError('mandatory_stage_missing_or_reordered')
    binding = hashlib.sha256(json.dumps(report['fingerprints'],sort_keys=True).encode()).hexdigest()
    for spec, evidence in zip(planned, report['stages']):
        validate_stage({**spec,'snapshot':binding}, evidence)
    a, b = report['stages'][-2]['result'], report['stages'][-1]['result']
    if (a.get('browser_checks') != 53 or a.get('browser_failures') != 0
            or a.get('renderer',{}).get('renderer_checks') != 6 or a['renderer'].get('failures') != 0
            or b.get('gate_a_browser_checks') != 61 or b.get('failures') != 0
            or b.get('replayed_surface_checks',{}).get('renderer',{}).get('renderer_checks') != 6
            or b['replayed_surface_checks']['renderer'].get('failures') != 0):
        raise RuntimeError('mandatory_browser_checks_incomplete')
    if complete:
        required=report['inventory']['session_browser_checks']
        seen=[]
        for stage in report['stages']:
            if stage['name'].startswith('session_browser_checks_'):
                result=stage['result']
                for scenario in result.get('scenarios',[]):
                    identity='tests.learning_os.session_browser_checks.CompleteBrowserTests.'+scenario['scenario']
                    if not scenario.get('checks') or scenario.get('real_provider_requests')!=0:
                        raise RuntimeError('complete_browser_checks_missing')
                    seen.append(identity)
        if seen!=required:raise RuntimeError('complete_browser_scenarios_incomplete')
    if getattr(args,'ingestion',False):
        seen=[]
        for stage in report['stages']:
            if stage['name'].startswith('ingestion_browser_checks_'):
                for scenario in stage['result'].get('scenarios',[]):
                    if not scenario.get('checks') or scenario.get('real_provider_requests')!=0:
                        raise RuntimeError('ingestion_browser_checks_missing')
                    seen.append('tests.learning_os.ingestion_browser_checks.IngestionBrowserTests.'+scenario['scenario'])
        if seen!=report['inventory']['ingestion_browser_checks']:raise RuntimeError('ingestion_browser_scenarios_incomplete')
        seen=[]
        for stage in report['stages']:
            if stage['name'].startswith('synchronization_browser_checks_'):
                for scenario in stage['result'].get('scenarios',[]):
                    if not scenario.get('checks') or scenario.get('real_provider_requests')!=0:
                        raise RuntimeError('synchronization_browser_checks_missing')
                    seen.append('tests.learning_os.synchronization_browser_checks.SynchronizationBrowserTests.'+scenario['scenario'])
        if seen!=report['inventory']['synchronization_browser_checks']:raise RuntimeError('synchronization_browser_scenarios_incomplete')
        seen=[]
        for stage in report['stages']:
            if stage['name'].startswith('latency_browser_checks_'):
                for scenario in stage['result'].get('scenarios',[]):
                    operations=scenario.get('operations',[])
                    if (not scenario.get('checks') or scenario.get('real_provider_requests')!=0
                            or scenario.get('mock_generations')!=2
                            or [op.get('operation') for op in operations]!=['attempt','continue']):
                        raise RuntimeError('latency_browser_checks_missing')
                    for operation in operations:
                        if (operation.get('browser',{}).get('post_count')!=1
                                or 'verification_seconds' not in operation.get('runtime',{})
                                or 'prepare_seconds' not in operation.get('worker',{})
                                or 'child_response_validation_seconds' not in operation.get('forwarder',{})):
                            raise RuntimeError('latency_measurements_incomplete')
                    seen.append('tests.learning_os.latency_browser_checks.LatencyBrowserTests.'+scenario['scenario'])
        if seen!=report['inventory']['latency_browser_checks']:raise RuntimeError('latency_browser_scenarios_incomplete')
