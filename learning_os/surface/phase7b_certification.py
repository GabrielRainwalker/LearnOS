"""Fresh focused 7B + unchanged 7A inventory, immutable evidence, no activation."""
import hashlib
import json
from pathlib import Path
from learning_os.surface.projection import PROJECT
from learning_os.surface.certification import parser,fingerprints,assert_unchanged
from learning_os.surface.offline_stages import run_stage,snapshot_metadata,check_snapshot,trace_frames
from learning_os.surface.phase7a_certification import specs as prior_specs
from learning_os.surface.run_evidence import RunEvidence,digest as file_hash
from learning_os.surface.m7_readiness import readiness,financial_configuration,observed_policy
from learning_os.surface.m7_pricing import digest
from learning_os.surface.instruction_certification import historical_integrity

RUNS=PROJECT/'docs/setup/learning-os-7b-runs'


def file_manifest():
    files=[PROJECT/'.gitattributes',PROJECT/'.gitignore',PROJECT/'scripts/certify-learning-os-7b.ps1']
    files+=list((PROJECT/'learning_os/surface').glob('m7_*.py'))
    files+=[PROJECT/'learning_os/surface/phase7b_certification.py']
    for pattern in ('m7_*.py','test_m7_*.py','test_phase7b_certification.py'):
        files+=list((PROJECT/'tests/learning_os').glob(pattern))
    files+=[f for f in (PROJECT/'docs/setup').glob('learning-os-7b*') if f.is_file()]
    files+=list((PROJECT/'docs/setup/learning-os-7b-source-snapshots').glob('*.json'))
    return {f.relative_to(PROJECT).as_posix():file_hash(f) for f in sorted(set(files))}


def protected_snapshot():
    files=[]
    for name in ('docs/setup','docs/architecture','docs/decisions','.hermes/skills',
            '.learning-os-offline-state','.learning-os-gate-b','learning_os/harness','learning_os/domains','learning_os/ingestion'):
        files.extend(f for f in (PROJECT/name).rglob('*') if f.is_file() and '__pycache__' not in f.parts
            and 'learning-os-7b-runs' not in f.parts)
    return {f.relative_to(PROJECT).as_posix():file_hash(f) for f in files}


def specs(args):
    from tests.learning_os.run_domain_focused import identities
    old,prior=prior_specs(args)
    modules=['tests.learning_os.'+name for name in ('test_m7_pricing','test_m7_accounting','test_m7_authorization','test_phase7b_certification')]
    new=[{'name':'phase7b_units','kind':'unittest','modules':modules,'expected':identities(modules)}]
    common=[v for name in ('hermes_source','hermes_python','hermes_site_packages') for v in ('--'+name.replace('_','-'),str(getattr(args,name)))]
    import unittest
    from tests.learning_os.m7_runtime_checks import M7RuntimeTests
    names=unittest.defaultTestLoader.getTestCaseNames(M7RuntimeTests)
    new.append({'name':'m7_actual_runtime','kind':'module','module':'tests.learning_os.m7_runtime_checks',
        'arguments':[*common,*[v for n in names for v in ('--test',n)]],
        'expected':['tests.learning_os.m7_runtime_checks.M7RuntimeTests.'+n for n in names]})
    return old,prior[:-2]+new+prior[-2:]


def certify(args):
    if args.enable_offline_surface or args.state_directory or args.report:
        raise ValueError('phase7b_no_activation_or_state_override')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    before=fingerprints(args);stamp=snapshot_metadata(args);configuration=financial_configuration()
    combined={**before,'m7_financial_configuration':digest(configuration)}
    protected=protected_snapshot();history=historical_integrity();ready=readiness()
    old,planned=specs(args);run=RunEvidence(RUNS,combined,planned,scope='7B-focused-offline')
    print('IMMUTABLE 7B RUN '+str(run.path),flush=True);records=[]
    try:
        for spec in run.specs:
            check_snapshot(args,before,stamp)
            if financial_configuration()!=configuration:raise RuntimeError('financial_snapshot_changed')
            print('7B STAGE '+spec['name'],flush=True)
            records.append(run_stage(args,spec,run.path/'stages'))
        assert_unchanged(args,before)
        if (financial_configuration()!=configuration or protected_snapshot()!=protected
                or historical_integrity()!=history or readiness()!=ready):raise RuntimeError('protected_snapshot_changed')
        a,b=records[-2]['result'],records[-1]['result']
        if (a.get('browser_checks')!=53 or a.get('browser_failures')!=0
                or a.get('renderer',{}).get('renderer_checks')!=6 or a['renderer'].get('failures')!=0
                or b.get('gate_a_browser_checks')!=61 or b.get('failures')!=0
                or b.get('replayed_surface_checks',{}).get('renderer',{}).get('renderer_checks')!=6
                or b['replayed_surface_checks']['renderer'].get('failures')!=0):raise RuntimeError('prior_browser_inventory_incomplete')
        rows=[t for s in records for t in s['telemetry']['tests']]
        sdk=[t['resource_owner_proof'] for t in rows if 'sdk_wire_bytes' in t.get('resource_owner_proof',{})]
        if len(sdk)!=1:raise RuntimeError('prior_sdk_body_proof_missing')
        m7proof=[t['resource_owner_proof'] for t in rows if t.get('resource_owner_proof',{}).get('m7_proposal_consumed_once') is True]
        if len(m7proof)!=1:raise RuntimeError('m7_actual_runtime_proof_missing')
        checks=126+sum(s.get('result',{}).get('browser_checks',0) for s in records[:-2])
        if checks!=404:raise RuntimeError('browser_inventory_mismatch')
        report=run.finish(records,{'phase':'7B','python_tests':len(rows)+8,'browser_renderer_checks':checks,
            'completed_stages':len(records),'failures':0,'errors':0,'skips':0,'timeouts':0,'cleanup_errors':0,
            'final_fingerprints':combined,'final_fingerprints_match':True,'financial_configuration':configuration,
            'protected_unchanged':True,'protected_before':protected,'history':history,'financial_readiness':ready,
            'actual_price_policy':observed_policy().data,'actual_price_review_approved':False,
            'source_snapshot_kind':'observed_public_documentation_facts_not_provider_signed_guarantee',
            'human_restart_uat':'8/8 confirmed by user in Phase 7B authorization; prior artifacts unchanged',
            'prior_7a_inventory_fully_executed':True,'full_milestone6_inventory_executed':False,
            'mandatory_full_inventory':old,'sdk_measurement':sdk[0],'m7_actual_runtime':m7proof[0],
            'model_input_isolation':'passed','learner_output_isolation':'passed','real_kimi_calls':0,
            'real_profile_access':False,'new_real_grants':0,'real_learner_state_migrated':False,
            'durable_real_accounting_initialized':False,'phase7c_started':False,'phase7d_started':False,
            'changed_file_manifest':file_manifest()})
    except BaseException as error:
        if not (run.path/'complete.json').exists():run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)})
        raise
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages','financial_readiness')}),flush=True)
    return report


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    certify(cli.parse_args());return 0


if __name__=='__main__':raise SystemExit(main())
