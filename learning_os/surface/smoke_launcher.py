"""Default offline certification. Explicit interactive authority for ONE smoke."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.live_certification import gate_a
from learning_os.surface.certification import parser, assert_unchanged, CertificationError
from learning_os.surface.smoke_transport import _SmokePermit, SmokeRuntime
from learning_os.surface.smoke_authorization import CONFIRMATION, billing_preflight, ENDPOINT
from learning_os.surface.projection import PROJECT, build_request
from learning_os.surface.smoke_diagnostics import smoke_failure_details
from learning_os.surface.session import SurfaceSession, isolated_env


def certify_smoke(args):
    original = gate_a(args)
    report = {'gate_a': original, 'gate_b_offline_passed': False, 'real_kimi_calls': 0,
              'live_activation_permitted': False, 'absolute_invoice_cap_proven': False}
    unit = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromNames([
        'tests.learning_os.test_smoke', 'tests.learning_os.test_response_validation']))
    report['gate_b_units'] = {'tests': unit.testsRun, 'failures': len(unit.failures), 'errors': len(unit.errors), 'skips': len(unit.skipped)}
    if not unit.wasSuccessful() or unit.skipped:
        raise CertificationError({**report, 'blocker': 'gate_b_units_failed'})
    with tempfile.TemporaryDirectory(prefix='learning-os-smoke-certification-') as folder:
        output = Path(folder) / 'runtime.json'
        result = subprocess.run([str(args.core_python), '-B', '-X', 'utf8', '-m', 'tests.learning_os.smoke_runtime_checks',
                                 '--hermes-source', str(args.hermes_source), '--hermes-python', str(args.hermes_python),
                                 '--hermes-site-packages', str(args.hermes_site_packages), '--report', str(output)],
                                cwd=PROJECT, env=isolated_env(folder), timeout=600)
        if output.exists():
            report['gate_b_runtime'] = json.loads(output.read_text())
        if result.returncode or not output.exists():
            raise CertificationError({**report, 'blocker': 'gate_b_runtime_failed'})
    assert_unchanged(args, original['fingerprints'])
    report['gate_b_offline_passed'] = True
    # Only this live object can reach the production supervisor; JSON is diagnostic.
    return _SmokePermit(original['fingerprints']), report


def smoke(args, permit):
    if type(permit) is not _SmokePermit or not args.authorize_real_smoke or not args.acknowledge_application_bound:
        raise RuntimeError('real_smoke_not_authorized')
    if not sys.stdin.isatty():
        raise RuntimeError('interactive_authorization_required')
    state = PROJECT / '.learning-os-gate-b'
    if args.state_directory != state:
        raise RuntimeError('fixed_smoke_journal_required')
    assert_unchanged(args, permit.fingerprints)
    # Finite admission estimate, not a provider invoice guarantee. Reject stale
    # pricing before confirmation, profile paths, worker launch or spending.
    billing_preflight(2560, acknowledged=True)
    print('This is an application admission bound, NOT a guaranteed invoice cap. Maximum estimated reservation: USD 0.047616; completion limit: 1024 including reasoning.', flush=True)
    print('Type exactly: ' + CONFIRMATION, flush=True)
    confirmation = input().strip()
    if confirmation != CONFIRMATION:
        raise RuntimeError('real_smoke_not_authorized')
    assert_unchanged(args, permit.fingerprints)
    if state.resolve() != state.absolute():
        raise RuntimeError('smoke_state_path_escape')
    state.mkdir(exist_ok=True)
    from tests.learning_os.test_harness import FIXTURE
    with tempfile.TemporaryDirectory(prefix='learning-os-authorized-smoke-') as folder:
        runtime = SmokeRuntime(args.hermes_source, args.hermes_python, args.hermes_site_packages, state / 'surface.sqlite3', permit)
        session = SurfaceSession(Path(folder) / 'core.db', state / 'surface.sqlite3', runtime)
        try:
            identity = session.snapshot()['request_id']
            raw = json.dumps(FIXTURE['initial'])
            session.harness.submit(session.session_id, identity, raw)
            plan = runtime.project_request(build_request(session.harness, session.session_id, learner_production=FIXTURE['initial']['production']))
            runtime.arm(plan, confirmation)
            receipt = session.operate(identity, 'attempt', raw)
            records = runtime.ledger.records()
            row = records[-1] if records else None
            return {**smoke_failure_details(receipt, runtime.last_forwarder),
                    'scope': 'one_gate_b_smoke', 'provider': 'kimi_open_platform', 'model': 'kimi-k3',
                    'endpoint': ENDPOINT, 'reasoning_effort': 'low', 'max_completion_tokens': 1024,
                    'stream': False, 'retries': 0, 'outcome': receipt['status'],
                    'accepted_action': receipt.get('instruction'), 'http_status': runtime.last_forwarder.get('http_status'),
                    'dispatch_reservations': len(records), 'usage': json.loads(row['usage_json']) if row and row['usage_json'] else None,
                    'reserved_micro_usd': row['reserved_micro_usd'] if row else 0,
                    'estimated_cost_micro_usd': row['cost_micro_usd'] if row else None,
                    'held_reservation_micro_usd': row['reserved_micro_usd'] if row and row['status'] != 'settled' else 0,
                    'released_headroom_micro_usd': max(0, row['reserved_micro_usd'] - row['cost_micro_usd']) if row and row['status'] == 'settled' else 0,
                    'upstream_request_count_confirmed': 1 if runtime.last_forwarder.get('http_status') is not None else None,
                    'upstream_request_count_bound': 1,
                    'reservation_status': row['status'] if row else None,
                    'harness_accepted': receipt['status'] == 'accepted',
                    'mastery_slots_unchanged': session.harness.state(session.session_id)['slots'] == {},
                    'live_activation_permitted': False, 'absolute_invoice_cap_proven': False}
        finally:
            session.close()
            runtime.close()


def main():
    cli = parser()
    cli.set_defaults(state_directory=PROJECT / '.learning-os-gate-b')
    cli.add_argument('--authorize-real-smoke', action='store_true')
    cli.add_argument('--acknowledge-application-bound', action='store_true')
    args = cli.parse_args()
    if args.enable_offline_surface or args.authorize_real_smoke != args.acknowledge_application_bound:
        raise SystemExit('No learner activation; both explicit smoke/risk authorizations are required.')
    try:
        permit, report = certify_smoke(args)
    except CertificationError as error:
        report = error.report
        if args.report:
            args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(report, indent=2), flush=True)
        return 1
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2), flush=True)
    if not args.authorize_real_smoke:
        return 0
    try:
        result = smoke(args, permit)
        if args.report:
            report['smoke_result'] = result  # fixed operator summary; no worker/provider transcripts
            args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(result, indent=2), flush=True)
    except Exception:
        print('{"outcome":"smoke_blocked_or_withheld","live_activation_permitted":false}', flush=True)
        return 1
    return 0 if result['harness_accepted'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
