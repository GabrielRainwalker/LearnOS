"""Fresh complete offline certification; explicit separate second-smoke approval."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.certification import parser, assert_unchanged, CertificationError
from learning_os.surface.smoke_launcher import certify_smoke
from learning_os.surface.second_transport import SecondSmokeRuntime, _SecondPermit
from learning_os.surface.second_authorization import CONFIRMATION, HISTORICAL_SHA, HOLD, legacy_snapshot
from learning_os.surface.smoke_authorization import billing_preflight, ENDPOINT
from learning_os.surface.projection import PROJECT, build_request
from learning_os.surface.session import SurfaceSession, isolated_env
from learning_os.surface.smoke_diagnostics import smoke_failure_details


def certify_second(args):
    _, baseline = certify_smoke(args)
    report = {'baseline': baseline, 'second_offline_passed': False, 'real_kimi_calls': 0,
              'real_profile_access': False, 'live_activation_permitted': False,
              'absolute_invoice_cap_proven': False}
    result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromName('tests.learning_os.test_second_smoke'))
    report['second_units'] = {'tests': result.testsRun, 'failures': len(result.failures),
                              'errors': len(result.errors), 'skips': len(result.skipped)}
    if not result.wasSuccessful() or result.skipped:
        raise CertificationError({**report, 'blocker': 'second_units_failed'})
    with tempfile.TemporaryDirectory(prefix='learning-os-second-certification-') as folder:
        path = Path(folder) / 'runtime.json'
        child = subprocess.run([str(args.core_python), '-B', '-X', 'utf8', '-m', 'tests.learning_os.second_runtime_checks',
                                '--hermes-source', str(args.hermes_source), '--hermes-python', str(args.hermes_python),
                                '--hermes-site-packages', str(args.hermes_site_packages), '--report', str(path)],
                               cwd=PROJECT, env=isolated_env(folder), timeout=600)
        if path.exists():
            report['second_runtime'] = json.loads(path.read_text(encoding='utf-8'))
        if child.returncode or not path.exists():
            raise CertificationError({**report, 'blocker': 'second_runtime_failed'})
    fp = baseline['gate_a']['fingerprints']
    assert_unchanged(args, fp)
    report.update(second_offline_passed=True, model_input_isolation='passed', learner_output_isolation='passed',
                  new_grant_scope='one_second_gate_b_smoke_only', retained_original_hold_micro_usd=HOLD)
    return _SecondPermit(fp), report


def preflight(args, permit):
    if (type(permit) is not _SecondPermit or not args.authorize_second_smoke
            or not args.acknowledge_retained_hold or not args.acknowledge_application_bound):
        raise RuntimeError('second_smoke_not_authorized')
    if not sys.stdin.isatty():
        raise RuntimeError('interactive_authorization_required')
    state = PROJECT / '.learning-os-gate-b'
    if args.state_directory != state or state.resolve() != state.absolute():
        raise RuntimeError('fixed_smoke_journal_required')
    # No legacy writers, no sidecar creation and no credentials during preflight.
    legacy_snapshot(state / 'surface.sqlite3', HISTORICAL_SHA)
    if (state / 'second.sqlite3').exists():
        raise RuntimeError('second_smoke_already_started_no_reauthorization')
    assert_unchanged(args, permit.fingerprints)
    billing_preflight(2560, acknowledged=True)
    return state


def smoke_second(args, permit):
    state = preflight(args, permit)
    print('Original unknown USD 0.044070 hold will remain unchanged. New reservation up to USD 0.047616; combined USD 0.091686. This is an application estimate, NOT an invoice guarantee. No retry, even after a crash before dispatch.', flush=True)
    print('Type exactly: ' + CONFIRMATION, flush=True)
    confirmation = input().strip()
    if confirmation != CONFIRMATION:
        raise RuntimeError('second_smoke_not_authorized')
    # Revalidate after human delay. Existence check also prevents routine reruns.
    state = preflight(args, permit)
    from tests.learning_os.test_harness import FIXTURE
    from learning_os.surface.certification import digest_tree
    def verify_dispatch():
        # Full runtime/dependency/config fingerprint is verified before launching
        # the worker. Recheck mutable application code at the request boundary
        # without spending the worker's header-wait budget hashing SDK binaries.
        current = digest_tree(PROJECT, {'.py', '.pyc', '.html', '.cjs', '.ps1', '.json', '.yaml'},
                              directories=['learning_os', 'tests/learning_os', 'scripts'])
        if current != permit.fingerprints['application']:
            raise RuntimeError('certified_application_changed')
    with tempfile.TemporaryDirectory(prefix='learning-os-second-smoke-') as folder:
        # Exclusive file creation refuses simultaneous launchers before authority.
        with (state / 'second.sqlite3').open('xb'):
            pass
        runtime = SecondSmokeRuntime(args.hermes_source, args.hermes_python, args.hermes_site_packages,
                                     state / 'second.sqlite3', state / 'surface.sqlite3', HISTORICAL_SHA, permit,
                                     verify=lambda: assert_unchanged(args, permit.fingerprints),
                                     verify_dispatch=verify_dispatch)
        session = SurfaceSession(Path(folder) / 'core.db', state / 'second.sqlite3', runtime)
        try:
            request = session.snapshot()['request_id']
            raw = json.dumps(FIXTURE['initial'])
            session.harness.submit(session.session_id, request, raw)
            plan = runtime.project_request(build_request(session.harness, session.session_id,
                                                          learner_production=FIXTURE['initial']['production']))
            runtime.arm(plan, confirmation, session.session_id, request)
            receipt = session.operate(request, 'attempt', raw)
            rows = runtime.ledger.records()
            row = rows[-1] if rows else None
            legacy_snapshot(state / 'surface.sqlite3', HISTORICAL_SHA)
            return {**smoke_failure_details(receipt, runtime.last_forwarder),
                    'scope': 'second_gate_b_smoke', 'grant_id': runtime.grant, 'request_id': request,
                    'reservation_id': row['id'] if row else None,
                    'outcome': receipt['status'], 'http_status': runtime.last_forwarder.get('http_status'),
                    'provider': 'kimi_open_platform', 'model': 'kimi-k3', 'endpoint': ENDPOINT,
                    'reasoning_effort': 'low', 'max_completion_tokens': 1024, 'stream': False, 'retries': 0,
                    'dispatch_reservations': len(rows), 'upstream_request_count_bound': 1,
                    'upstream_request_count_confirmed': 1 if runtime.last_forwarder.get('http_status') is not None else None,
                    'usage': json.loads(row['usage_json']) if row and row['usage_json'] else None,
                    'new_reserved_micro_usd': row['reserved_micro_usd'] if row else 0,
                    'estimated_cost_micro_usd': row['cost_micro_usd'] if row else None,
                    'reservation_status': row['status'] if row else None,
                    'retained_original_hold_micro_usd': HOLD, 'original_journal_sha256': HISTORICAL_SHA,
                    'harness_accepted': receipt['status'] == 'accepted',
                    'mastery_slots_unchanged': session.harness.state(session.session_id)['slots'] == {},
                    'live_activation_permitted': False, 'absolute_invoice_cap_proven': False}
        finally:
            session.close()
            runtime.close()


def main():
    cli = parser()
    cli.set_defaults(state_directory=PROJECT / '.learning-os-gate-b')
    cli.add_argument('--authorize-second-smoke', action='store_true')
    cli.add_argument('--acknowledge-retained-hold', action='store_true')
    cli.add_argument('--acknowledge-application-bound', action='store_true')
    args = cli.parse_args()
    flags = (args.authorize_second_smoke, args.acknowledge_retained_hold, args.acknowledge_application_bound)
    if args.enable_offline_surface or any(flags) and not all(flags):
        raise SystemExit('No learner activation; all three explicit second-smoke acknowledgements are required.')
    try:
        permit, report = certify_second(args)
    except CertificationError as error:
        report = error.report
        if args.report:
            args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report, indent=2), flush=True)
        return 1
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2), flush=True)
    if not all(flags):
        return 0
    try:
        result = smoke_second(args, permit)
        report['second_smoke_result'] = result
        if args.report:
            args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(result, indent=2), flush=True)
        return 0 if result['harness_accepted'] else 1
    except Exception:
        print('{"outcome":"second_smoke_blocked_or_withheld","live_activation_permitted":false}', flush=True)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
