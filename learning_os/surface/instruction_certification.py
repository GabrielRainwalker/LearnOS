"""Offline-only certification; never invokes smoke(), issues a grant or activates UI."""
import hashlib
import json
import subprocess
import unittest

from learning_os.surface.certification import parser, CertificationError
from learning_os.surface.projection import PROJECT


def infrastructure_failure(error):
    """Fixed diagnostic fields only, including cleanup masking a suite timeout."""
    result = {'blocker': 'certification_infrastructure_failure'}
    seen = set()
    while error is not None and id(error) not in seen and len(seen) < 8:
        seen.add(id(error))
        if isinstance(error, subprocess.TimeoutExpired):
            result['suite_timeout'] = True
            if type(error.timeout) in (int, float) and 0 < error.timeout <= 3600:
                result['timeout_seconds'] = error.timeout
        if isinstance(error, PermissionError) and getattr(error, 'winerror', None) == 32:
            result['cleanup_file_in_use'] = True
        error = error.__context__
    return result


def historical_integrity():
    evidence = json.loads((PROJECT / 'docs/setup/learning-os-instruction-selection-evidence.json').read_text())
    matches = {row['file']: hashlib.sha256((PROJECT / '.learning-os-gate-b' / row['file']).read_bytes()).hexdigest() == row['sha256']
               for row in evidence['journals']}
    reports = {name: hashlib.sha256((PROJECT / 'docs/setup' / name).read_bytes()).hexdigest() == sha
               for name, sha in evidence['reports'].items()}
    if not all(matches.values()) or not all(reports.values()):
        raise CertificationError({'blocker': 'historical_integrity_failed', 'live_activation_permitted': False})
    return {'journals_unchanged': matches, 'historical_reports_unchanged': reports}


def main():
    cli = parser()
    args = cli.parse_args()
    if args.enable_offline_surface:
        raise SystemExit('This runner has no activation or authorization path.')
    if args.report and args.report.resolve() != PROJECT/'docs/setup/learning-os-instruction-selection-results.json':
        raise SystemExit('Separate fixed diagnostic report required; historical reports cannot be overwritten.')
    report = {'offline_only': True, 'real_kimi_calls': 0, 'real_profile_access': False,
              'live_activation_permitted': False, 'fourth_grant_permitted': False}
    try:
        report['history_before'] = historical_integrity()
        from learning_os.surface.offline_stages import certify_stages
        directory = PROJECT/'docs/setup/learning-os-offline-stage-results'
        directory.mkdir(exist_ok=True)
        # A fresh in-memory execution record only; existing JSON cannot supply
        # stages or activation authority. Evidence files are diagnostic outputs.
        def progress(stages):
            report['complete_certification'] = stages
            if args.report:
                args.report.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
        baseline = certify_stages(args, directory, progress)
        report['complete_certification'] = baseline
        report['history_after'] = historical_integrity()
        report.update(offline_passed=True, model_input_isolation='passed', learner_output_isolation='passed')
    except CertificationError as error:
        report.update(offline_passed=False, failure=error.report)
    except Exception as error:
        report.update(offline_passed=False, failure=infrastructure_failure(error))
    try:
        report['history_after'] = historical_integrity()
    except CertificationError:
        report.update(offline_passed=False, history_after={'unchanged': False})
    if args.report:
        target = args.report.resolve()
        if target != PROJECT / 'docs/setup/learning-os-instruction-selection-results.json':
            raise SystemExit('Separate fixed diagnostic report required; historical reports cannot be overwritten.')
        target.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'offline_passed':report.get('offline_passed',False),
        'stages':len(report.get('complete_certification',{}).get('stages',[])),
        'report':str(args.report), 'live_activation_permitted':False}), flush=True)
    return 0 if report.get('offline_passed') else 1


if __name__ == '__main__':
    raise SystemExit(main())
