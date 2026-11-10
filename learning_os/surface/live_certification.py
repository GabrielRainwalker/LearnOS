"""Gate A only. Fresh execution; no live endpoint, real key, or Gate B switch."""
import json
import subprocess
import tempfile
import unittest
import traceback
import time
from pathlib import Path

from learning_os.surface.certification import parser, certify, fingerprints, assert_unchanged, CertificationError
from learning_os.surface.projection import PROJECT, PIN
from learning_os.surface.live_transport import MockForwardingRuntime
from learning_os.surface.session import SurfaceSession, isolated_env
from learning_os.surface.server import LocalSurface, _AcceptancePermit


def browser_checks(args):
    from tests.learning_os.live_mock import KimiMock
    from tests.learning_os.surface_browser_runner import run_browser, run_browser_child
    from tests.learning_os.test_harness import FIXTURE
    with tempfile.TemporaryDirectory(prefix='learning-os-kimi-browser-') as folder, KimiMock(folder) as peer:
        runtime_holder = []
        def factory(source, python, dependencies, journal):
            runtime = MockForwardingRuntime(source, python, dependencies, peer.target, journal)
            runtime_holder.append(runtime)
            return runtime
        replay = run_browser(args.hermes_source, args.hermes_python, args.hermes_site_packages,
                             args.browser_node, args.browser_node_modules, args.browser_executable,
                             runtime_factory=factory)
        if len(peer.calls) != 2 or peer.max_active != 1:
            raise AssertionError('mock_browser_generation_mismatch')
        for call in peer.calls:
            if call['body'].get('reasoning_effort') != 'low' or len(call['wire']) > 4096 or not call['authorization_ok'] or call['admission_forwarded']:
                raise AssertionError('mock_browser_request_boundary_failed')
    with tempfile.TemporaryDirectory(prefix='learning-os-kimi-budget-browser-') as folder, KimiMock(folder) as peer:
        root = Path(folder)
        clock = [1791900000.0]
        runtime = MockForwardingRuntime(args.hermes_source, args.hermes_python, args.hermes_site_packages,
                                        peer.target, root / 'surface.db', clock=lambda: clock[0])
        session = SurfaceSession(root / 'core.db', root / 'surface.db', runtime)
        # Financial fixture only; never fake the agent loop or write mastery.
        for index in range(10):
            identity = runtime.ledger.reserve(session.session_id, 'earlier-cost-' + str(index), 1, 2300)
            runtime.ledger.dispatch(identity)
            runtime.ledger.settle(identity, {'prompt_tokens': 600, 'completion_tokens': 1400})
            clock[0] += 61
        surface = LocalSurface(session, _AcceptancePermit()).start()
        # Offline acceptance fixture: exercise receipt -> public refresh ordering.
        # The old browser assertion raced this GET; no application policy changes.
        handler = surface.server.RequestHandlerClass
        original_get = handler.do_GET
        def delayed_public_refresh(request):
            if request.path == '/api/session' and session.harness.state(session.session_id)['phase'] == 'Diagnose':
                time.sleep(.5)
            return original_get(request)
        handler.do_GET = delayed_public_refresh
        try:
            path = root / 'browser-spec.json'
            path.write_text(json.dumps({'url': surface.url, 'browser': str(args.browser_executable),
                                        'nodeModules': str(args.browser_node_modules), 'fixture': FIXTURE}), encoding='utf-8')
            budget = run_browser_child(args.browser_node, 'live_browser_checks.cjs', path, root, phase='budget')
            budget['public_refresh_delay_ms'] = 500
            if peer.calls or len(session.harness.attempts(session.session_id)) != 1 or session.harness.state(session.session_id)['slots']:
                raise AssertionError('budget_browser_changed_evidence_or_dispatched')
            if len(runtime.ledger.records()) != 10:
                raise AssertionError('budget_refusal_reserved_or_reset_spending')
        finally:
            surface.close()
            session.close()
            runtime.close()
    return {'replayed_surface_checks': replay, 'budget_checks': budget,
            'gate_a_browser_checks': replay['browser_checks'] + budget['browser_checks'], 'failures': 0}


def gate_a(args):
    before = fingerprints(args)
    print('Gate A: original certification, synthetic forwarding only.', flush=True)
    _, original = certify(args)
    report = {'hermes_commit': PIN, 'fingerprints': before, 'original_certification': original,
              'gate_a_passed': False, 'gate_b_enabled': False, 'live_activation_permitted': False,
              'real_kimi_calls': 0, 'real_profile_access': False, 'full_v1_acceptance': False,
              'scope': 'offline_local_https_mock_only'}
    suite = unittest.defaultTestLoader.loadTestsFromNames(['tests.learning_os.test_live_usage', 'tests.learning_os.test_live_transport'])
    unit = unittest.TextTestRunner(verbosity=2).run(suite)
    report['gate_a_unit'] = {'tests': unit.testsRun, 'failures': len(unit.failures), 'errors': len(unit.errors), 'skips': len(unit.skipped)}
    if not unit.wasSuccessful() or unit.skipped:
        raise CertificationError({**report, 'blocker': 'gate_a_unit_failed'})
    with tempfile.TemporaryDirectory(prefix='learning-os-kimi-certification-') as folder:
        path = Path(folder) / 'runtime-results.json'
        child = subprocess.run([str(args.core_python), '-B', '-X', 'utf8', '-m', 'tests.learning_os.live_runtime_checks',
                                '--hermes-source', str(args.hermes_source), '--hermes-python', str(args.hermes_python),
                                '--hermes-site-packages', str(args.hermes_site_packages), '--report', str(path)],
                               cwd=PROJECT, env=isolated_env(folder), timeout=600)
        if path.exists():
            report['gate_a_runtime'] = json.loads(path.read_text(encoding='utf-8'))
        if child.returncode or not path.exists():
            raise CertificationError({**report, 'blocker': 'gate_a_runtime_failed'})
    try:
        report['gate_a_browser'] = browser_checks(args)
    except Exception as error:
        # Fixed certification result; detailed test diagnostics never enter learner UI.
        print('Gate A browser checks failed: ' + type(error).__name__, flush=True)
        failure = {'type': type(error).__name__, 'message': str(error), 'traceback': traceback.format_exc(),
                   'process': getattr(error, 'diagnostics', None)}
        raise CertificationError({**report, 'blocker': 'gate_a_browser_failed', 'browser_failure': failure}) from error
    assert_unchanged(args, before)
    report.update(gate_a_passed=True, model_input_isolation='passed', learner_output_isolation='passed',
                  completion_limit_contract='mock_verified_real_model_behavior_unverified',
                  input_reservation_contract='utf8_bytes_plus_1024_estimate_real_tokenizer_unverified',
                  tier_zero='3_rpm_concurrency_1_no_retries', maximum_reservation_micro_usd=46080)
    return report


def main():
    # Reuse path arguments; refuse activation flags before any certification/files.
    args = parser().parse_args()
    if args.enable_offline_surface:
        raise SystemExit('Gate A only: activation is disabled.')
    try:
        report = gate_a(args)
    except CertificationError as error:
        report = error.report
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2), flush=True)
    return 0 if report.get('gate_a_passed') else 1


if __name__ == '__main__':
    raise SystemExit(main())
