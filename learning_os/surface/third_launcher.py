"""Offline by default. A fixed final smoke requires a new interactive decision."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.certification import parser, assert_unchanged, CertificationError, digest_tree
from learning_os.surface.second_launcher import certify_second
from learning_os.surface.third_transport import ThirdSmokeRuntime, _ThirdPermit
from learning_os.surface.third_authorization import CONFIRMATION, history_snapshot, SECOND_SHA, SETTLED
from learning_os.surface.second_authorization import HISTORICAL_SHA, HOLD
from learning_os.surface.smoke_authorization import billing_preflight, ENDPOINT
from learning_os.surface.projection import PROJECT, build_request
from learning_os.surface.session import SurfaceSession, isolated_env
from learning_os.surface.smoke_diagnostics import smoke_failure_details, safe_forwarder_diagnostics


POLICY_CODES = frozenset({'wrong_phase', 'forbidden_transition', 'invalid_turn', 'second_tutor_turn',
    'session_not_authorized', 'intervention_requires_failed_attempt_and_diagnosis', 'early_reveal',
    'hint_requires_level', 'assistance_mismatch', 'assistance_downgrade', 'forbidden_output', 'noncanonical_instruction'})


def harness_rejection(session, request):
    with session.harness._store.lock:
        row = session.harness._store.db.execute('SELECT last_code FROM violations WHERE session_id=? AND turn_id=?',
                                                (session.session_id, request)).fetchone()
    return row[0] if row and row[0] in POLICY_CODES else None


def outcome_kind(receipt, forwarder, *, harness_rejection=None):
    f = safe_forwarder_diagnostics(forwarder)
    if receipt.get('status') == 'accepted' and f.get('code') == 'ok':
        return 'accepted_by_harness'
    if f.get('code') == 'ok':
        return 'harness_policy_rejection' if harness_rejection in POLICY_CODES else 'post_validation_application_failure'
    if f.get('validation_failure') == 'instruction_canonical':
        return 'pedagogical_contract_rejection'
    if f.get('code') in ('invalid_provider_response', 'output_limit'):
        if f.get('stage') == 'response_validation' or f.get('validation_failure') is not None:
            return 'provider_response_contract_rejection'
        if f.get('http_status') is not None:
            return 'provider_response_read_failure'
        if f.get('stage') in ('tls_setup', 'transport_setup', 'http_exchange'):
            return 'provider_transport_failure'
        return 'application_or_admission_failure'
    if f.get('code') == 'usage_unknown':
        return 'provider_accounting_failure'
    if f.get('http_status') is not None and f['http_status'] != 200:
        return 'provider_http_failure'
    if f.get('code') in ('provider_timeout', 'provider_unavailable'):
        return 'provider_transport_failure'
    return 'application_or_admission_failure'


def certify_third(args):
    _, previous = certify_second(args)
    report = {'previous_certification': previous, 'third_offline_passed': False,
              'real_kimi_calls': 0, 'real_profile_access': False, 'live_activation_permitted': False}
    unit = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromName('tests.learning_os.test_third_smoke'))
    report['third_units'] = {'tests': unit.testsRun, 'failures': len(unit.failures), 'errors': len(unit.errors), 'skips': len(unit.skipped)}
    if not unit.wasSuccessful() or unit.skipped:
        raise CertificationError({**report, 'blocker': 'third_units_failed'})
    with tempfile.TemporaryDirectory(prefix='learning-os-third-certification-') as folder:
        path = Path(folder) / 'runtime.json'
        child = subprocess.run([str(args.core_python), '-B', '-X', 'utf8', '-m', 'tests.learning_os.third_runtime_checks',
            '--hermes-source', str(args.hermes_source), '--hermes-python', str(args.hermes_python),
            '--hermes-site-packages', str(args.hermes_site_packages), '--report', str(path)],
            cwd=PROJECT, env=isolated_env(folder), timeout=900)
        if path.exists():
            report['third_runtime'] = json.loads(path.read_text())
        if child.returncode or not path.exists():
            raise CertificationError({**report, 'blocker': 'third_runtime_failed'})
    fp = previous['baseline']['gate_a']['fingerprints']
    assert_unchanged(args, fp)
    report.update(third_offline_passed=True, model_input_isolation='passed', learner_output_isolation='passed',
                  scope='one_third_and_final_diagnostic_smoke_only', absolute_invoice_cap_proven=False)
    return _ThirdPermit(fp), report


def preflight(args, permit):
    if (type(permit) is not _ThirdPermit or not args.authorize_third_and_final_smoke
            or not args.acknowledge_prior_exposure or not args.acknowledge_application_bound):
        raise RuntimeError('third_smoke_not_authorized')
    if not sys.stdin.isatty():
        raise RuntimeError('interactive_authorization_required')
    state = PROJECT / '.learning-os-gate-b'
    if args.state_directory != state or state.resolve() != state.absolute():
        raise RuntimeError('fixed_smoke_journal_required')
    history_snapshot(state / 'surface.sqlite3')
    if (state / 'third.sqlite3').exists():
        raise RuntimeError('final_smoke_already_started_no_reauthorization')
    billing_preflight(2560, acknowledged=True)
    assert_unchanged(args, permit.fingerprints)
    return state


def smoke_third(args, permit):
    state = preflight(args, permit)
    print('Third and FINAL request. Retain USD 0.044070 unknown hold and USD 0.006378 settled estimate. New reservation at most USD 0.047616; session exposure at least USD 0.098064 at that maximum. Application estimate, NOT invoice guarantee. No retry or fourth grant.', flush=True)
    print('Type exactly: ' + CONFIRMATION, flush=True)
    confirmation = input().strip()
    if confirmation != CONFIRMATION:
        raise RuntimeError('third_smoke_not_authorized')
    state = preflight(args, permit)
    def verify_dispatch():
        current = digest_tree(PROJECT, {'.py', '.pyc', '.html', '.cjs', '.ps1', '.json', '.yaml'},
                              directories=['learning_os', 'tests/learning_os', 'scripts'])
        if current != permit.fingerprints['application']:
            raise RuntimeError('certified_application_changed')
    with tempfile.TemporaryDirectory(prefix='learning-os-final-smoke-') as folder:
        with (state / 'third.sqlite3').open('xb'):
            pass
        runtime = ThirdSmokeRuntime(args.hermes_source, args.hermes_python, args.hermes_site_packages,
            state / 'third.sqlite3', state / 'surface.sqlite3', permit,
            verify=lambda: assert_unchanged(args, permit.fingerprints), verify_dispatch=verify_dispatch)
        session = SurfaceSession(Path(folder) / 'core.db', state / 'third.sqlite3', runtime)
        try:
            from tests.learning_os.test_harness import FIXTURE
            request = session.snapshot()['request_id']
            raw = json.dumps(FIXTURE['initial'])
            session.harness.submit(session.session_id, request, raw)
            plan = runtime.project_request(build_request(session.harness, session.session_id,
                learner_production=FIXTURE['initial']['production']))
            runtime.arm(plan, confirmation, session.session_id, request)
            receipt = session.operate(request, 'attempt', raw)
            records = runtime.ledger.records()
            row = records[-1] if records else None
            history_snapshot(state / 'surface.sqlite3')
            rejection = harness_rejection(session, request)
            kind = outcome_kind(receipt, runtime.last_forwarder, harness_rejection=rejection)
            return {**smoke_failure_details(receipt, runtime.last_forwarder), 'scope': 'third_and_final_gate_b_smoke',
                'outcome': receipt['status'], 'outcome_kind': kind, 'harness_rejection': rejection,
                'harness_accepted': kind == 'accepted_by_harness',
                'grant_id': runtime.grant, 'request_id': request, 'reservation_id': row['id'] if row else None,
                'provider': 'kimi_open_platform', 'model': 'kimi-k3', 'endpoint': ENDPOINT,
                'reasoning_effort': 'low', 'max_completion_tokens': 1024, 'stream': False, 'retries': 0,
                'http_status': runtime.last_forwarder.get('http_status'), 'dispatch_reservations': len(records),
                'upstream_request_count_bound': 1,
                'upstream_request_count_confirmed': 1 if runtime.last_forwarder.get('http_status') is not None else None,
                'reservation_status': row['status'] if row else None, 'new_reserved_micro_usd': row['reserved_micro_usd'] if row else 0,
                'usage': json.loads(row['usage_json']) if row and row['usage_json'] else None,
                'first_journal_sha256': HISTORICAL_SHA, 'second_journal_sha256': SECOND_SHA,
                'retained_unknown_hold_micro_usd': HOLD, 'prior_settled_micro_usd': SETTLED,
                'mastery_slots_unchanged': session.harness.state(session.session_id)['slots'] == {},
                'fourth_grant_permitted': False, 'live_activation_permitted': False, 'absolute_invoice_cap_proven': False}
        finally:
            session.close()
            runtime.close()


def main():
    cli = parser()
    cli.set_defaults(state_directory=PROJECT / '.learning-os-gate-b')
    cli.add_argument('--authorize-third-and-final-smoke', action='store_true')
    cli.add_argument('--acknowledge-prior-exposure', action='store_true')
    cli.add_argument('--acknowledge-application-bound', action='store_true')
    args = cli.parse_args()
    flags = (args.authorize_third_and_final_smoke, args.acknowledge_prior_exposure, args.acknowledge_application_bound)
    if args.enable_offline_surface or any(flags) and not all(flags):
        raise SystemExit('No learner activation; all three final-smoke acknowledgements are required.')
    try:
        permit, report = certify_third(args)
    except CertificationError as error:
        report = error.report
        if args.report: args.report.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
        print(json.dumps(report, indent=2), flush=True)
        return 1
    if args.report: args.report.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
    print(json.dumps(report, indent=2), flush=True)
    if not all(flags): return 0
    try:
        result = smoke_third(args, permit)
        report['third_smoke_result'] = result
        if args.report: args.report.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
        print(json.dumps(result, indent=2), flush=True)
        return 0 if result['harness_accepted'] else 1
    except Exception:
        print('{"outcome":"final_smoke_blocked_or_withheld","live_activation_permitted":false}', flush=True)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
