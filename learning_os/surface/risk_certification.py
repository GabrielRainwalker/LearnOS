"""Complete prior inventory plus financial-risk revision; immutable offline only."""
import json
from pathlib import Path
import unittest

from learning_os.surface.projection import PROJECT
from learning_os.surface.certification import parser, fingerprints, assert_unchanged
from learning_os.surface.offline_stages import run_stage, snapshot_metadata, check_snapshot, trace_frames
from learning_os.surface.phase7b_certification import specs as focused_specs, protected_snapshot
from learning_os.surface.milestone6_certification import validate_complete
from learning_os.surface.run_evidence import RunEvidence, digest as file_hash
from learning_os.surface.m7_pricing import digest
from learning_os.surface.m7_readiness import financial_configuration, readiness
from learning_os.surface.m7_risk import approved_policy
from learning_os.surface.instruction_certification import historical_integrity

RUNS=PROJECT/'docs/setup/learning-os-risk-revision-runs'
CHANGED=(
    '.gitattributes','learning_os/surface/m7_accounting.py','learning_os/surface/m7_authorization.py',
    'learning_os/surface/m7_pricing.py','learning_os/surface/m7_readiness.py','learning_os/surface/m7_risk.py',
    'learning_os/surface/risk_certification.py','tests/learning_os/test_m7_accounting.py',
    'tests/learning_os/test_m7_authorization.py','tests/learning_os/test_phase7b_certification.py',
    'tests/learning_os/m7_runtime_checks.py','tests/learning_os/test_m7_risk.py',
    'tests/learning_os/risk_runtime_checks.py','tests/learning_os/test_risk_certification.py',
    'scripts/certify-learning-os-risk.ps1','docs/setup/learning-os-financial-risk-v1.json',
    'docs/setup/learning-os-financial-risk-revision.md',
)


def protected():
    # Generated evidence for this runner cannot be part of the protected input
    # snapshot. Prior 7A/7B artifacts below remain protected byte-for-byte.
    data={n:h for n,h in protected_snapshot().items()
        if not n.startswith('docs/setup/learning-os-risk-revision-runs/')}
    data.update({p.relative_to(PROJECT).as_posix():file_hash(p)
        for p in (PROJECT/'docs/setup/learning-os-7b-runs').rglob('*') if p.is_file()})
    return data


def specs(args):
    from tests.learning_os.run_domain_focused import identities
    complete,focused=focused_specs(args)
    # Every formerly mandatory stage executes, not just the focused 7B selection.
    names={s['name'] for s in complete}
    covered={i for s in complete for i in s['expected']}
    extra=[]
    for s in focused:
        if s['name'] in names: continue
        overlap=covered.intersection(s['expected'])
        if overlap:
            if overlap!=set(s['expected']): raise RuntimeError('partially_overlapping_stage_inventory')
            # Focused provider partitions are already executed by the complete
            # runtime suites. Verify the IDs, never count their execution twice.
            continue
        extra.append(s); covered.update(s['expected'])
    units=['tests.learning_os.test_m7_risk','tests.learning_os.test_risk_certification']
    extra.append({'name':'risk_revision_units','kind':'unittest','modules':units,'expected':identities(units)})
    from tests.learning_os.risk_runtime_checks import RiskRuntimeTests
    methods=unittest.defaultTestLoader.getTestCaseNames(RiskRuntimeTests)
    common=[v for n in ('hermes_source','hermes_python','hermes_site_packages')
        for v in ('--'+n.replace('_','-'),str(getattr(args,n)))]
    extra.append({'name':'risk_actual_runtime','kind':'module','module':'tests.learning_os.risk_runtime_checks',
        'arguments':[*common,*[v for n in methods for v in ('--test',n)]],
        'expected':['tests.learning_os.risk_runtime_checks.RiskRuntimeTests.'+n for n in methods]})
    return complete[:-2]+extra+complete[-2:]


def certify(args):
    if args.enable_offline_surface or args.state_directory or args.report:
        raise ValueError('risk_revision_no_activation_or_state_override')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    before=fingerprints(args);stamp=snapshot_metadata(args);config=financial_configuration()
    combined={**before,'m7_financial_configuration':digest(config)}
    prior=protected();history=historical_integrity();status=readiness()
    manifest={n:file_hash(PROJECT/n) for n in CHANGED}
    planned=specs(args)
    run=RunEvidence(RUNS,combined,planned,scope='risk-revision-all-mandatory-offline-tests')
    print('IMMUTABLE RISK REVISION RUN '+str(run.path),flush=True)
    records=[]
    try:
        for spec in run.specs:
            check_snapshot(args,before,stamp)
            if financial_configuration()!=config: raise RuntimeError('financial_snapshot_changed')
            print('RISK STAGE '+spec['name'],flush=True)
            records.append(run_stage(args,spec,run.path/'stages'))
        assert_unchanged(args,before)
        if (financial_configuration()!=config or protected()!=prior or historical_integrity()!=history
                or readiness()!=status or {n:file_hash(PROJECT/n) for n in CHANGED}!=manifest):
            raise RuntimeError('protected_snapshot_changed')
        validate_complete(args,{'stages':records,'fingerprints':combined},run.specs)
        tests=[t for s in records for t in s['telemetry']['tests']]
        proof=[t['resource_owner_proof'] for t in tests
            if t.get('resource_owner_proof',{}).get('risk_revision_actual_hermes_https') is True]
        if len(proof)!=1: raise RuntimeError('risk_actual_runtime_proof_missing')
        checks=126+sum(s.get('result',{}).get('browser_checks',0) for s in records[:-2])
        if checks!=998: raise RuntimeError('complete_browser_inventory_mismatch')
        report=run.finish(records,{'phase':'7B-financial-risk-revision','python_tests':len(tests)+8,
            'browser_renderer_checks':checks,'completed_stages':len(records),'failures':0,'errors':0,
            'skips':0,'timeouts':0,'cleanup_errors':0,'final_fingerprints':combined,
            'final_fingerprints_match':True,'financial_configuration':config,'protected_before':prior,
            'protected_unchanged':True,'history':history,'financial_readiness':status,
            'risk_policy':approved_policy(),'all_prior_mandatory_tests_executed':True,
            'model_input_isolation':'passed','learner_output_isolation':'passed',
            'actual_hermes_risk_proof':proof[0],'real_kimi_calls':0,'real_profile_access':False,
            'new_real_grants':0,'durable_real_accounting_initialized':False,
            'phase7c_started':False,'real_learner_state_migrated':False,'changed_file_manifest':manifest})
    except BaseException as error:
        if not (run.path/'complete.json').exists():
            run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)})
        raise
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages','financial_readiness')}),flush=True)
    return report


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    certify(cli.parse_args());return 0


if __name__=='__main__':raise SystemExit(main())
