"""Complete Milestone 6 offline evidence; no activation, grants or real-state API."""
import hashlib
import json
from pathlib import Path

from learning_os.surface.certification import parser,fingerprints,assert_unchanged
from learning_os.surface.offline_stages import (inventory,stage_plan,validate_aggregate,
    validate_stage,run_stage,snapshot_metadata,check_snapshot,trace_frames)
from learning_os.surface.catalog_certification import stage_specs as catalog_specs,preserved_evidence
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.surface.projection import PROJECT

REPORT=PROJECT/'docs/setup/learning-os-m6d-results.json'
STAGES=PROJECT/'docs/setup/learning-os-m6d-stages'
EXTRA_UNITS=('test_domain_packages','test_multi_exercise_storage','test_domain_integration',
    'test_catalog_session','test_catalog_launcher','test_programming_boundary',
    'test_milestone6_migration','test_milestone6_certification')


def stage_specs(args):
    from tests.learning_os.run_domain_focused import identities
    old=list(stage_plan(args,inventory(complete=True,ingestion=True),complete=True))
    extra=[{'name':module,'kind':'unittest','modules':['tests.learning_os.'+module],
            'expected':identities(['tests.learning_os.'+module])} for module in EXTRA_UNITS]
    extra.extend(s for s in catalog_specs(args) if s.get('module') in
        ('tests.learning_os.domain_runtime_checks','tests.learning_os.catalog_browser_checks'))
    return old[:-2]+extra+old[-2:]


def validate_execution(specs,records):
    names=[s['name'] for s in specs]
    if len(set(names))!=len(names) or names!=[s.get('name') for s in records]:
        raise RuntimeError('mandatory_stage_missing_duplicate_or_reordered')
    ids=[]
    for spec,record in zip(specs,records):
        validate_stage(spec,record)
        ids.extend(t['id'] for t in record['telemetry']['tests'])
    if len(set(ids))!=len(ids):raise RuntimeError('duplicate_test_inventory')


def protected_files():
    # Only hash bytes; never open real learner/financial SQLite connections.
    files=[f for prefix in ('learning-os-m6c','learning-os-ingestion')
        for f in (PROJECT/'docs/setup').glob(prefix+'*') if f.is_file()]
    for directory in ('docs/setup/learning-os-m6c-stages','docs/setup/learning-os-m6c-interrupted-evidence',
            'docs/setup/learning-os-ingestion-stage-results','docs/decisions','docs/architecture',
            '.hermes/skills','.learning-os-offline-state','.learning-os-gate-b'):
        files.extend(f for f in (PROJECT/directory).rglob('*') if f.is_file())
    return {**preserved_evidence(),**{f.relative_to(PROJECT).as_posix():
        hashlib.sha256(f.read_bytes()).hexdigest() for f in files}}


def validate_complete(args,report,specs):
    validate_execution(specs,report['stages'])
    # Reuse every old aggregate requirement, including scenario and latency data.
    old_inventory=inventory(complete=True,ingestion=True)
    old_specs=list(stage_plan(args,old_inventory,complete=True))
    records={s['name']:s for s in report['stages']}
    validate_aggregate({'inventory':old_inventory,'fingerprints':report['fingerprints'],
        'stages':[records[s['name']] for s in old_specs]},args,complete=True)
    expected=[i for s in specs if s.get('module')=='tests.learning_os.catalog_browser_checks' for i in s['expected']]
    seen=[];checks=0
    for s in report['stages']:
        if s['name'].startswith('catalog_browser_checks_'):
            result=s['result']
            if result.get('real_kimi_calls')!=0:raise RuntimeError('catalog_real_provider_refused')
            for scenario in result.get('scenarios',[]):
                if not scenario.get('checks') or type(scenario.get('mock_calls')) is not int:
                    raise RuntimeError('catalog_browser_checks_missing')
                seen.append('tests.learning_os.catalog_browser_checks.CatalogBrowserTests.'+scenario['scenario'])
                checks+=len(scenario['checks'])
    if seen!=expected or len(seen)!=10 or checks!=278:
        raise RuntimeError('catalog_browser_inventory_incomplete')


def certify(args):
    if args.enable_offline_surface or args.report or args.state_directory:
        raise RuntimeError('milestone6_has_no_activation_or_state_path')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    before=fingerprints(args);stamp=snapshot_metadata(args)
    old=protected_files();history=historical_integrity()
    specs=stage_specs(args)
    binding=hashlib.sha256(json.dumps(before,sort_keys=True).encode()).hexdigest()
    specs=[{**s,'snapshot':binding} for s in specs]
    report={'phase':'6D','offline_passed':False,'full_milestone6_certification':False,
        'live_activation_permitted':False,'real_state_activation_permitted':False,
        'real_state_migrated':False,'fourth_grant_permitted':False,'real_kimi_calls':0,
        'real_profile_access':False,'learner_code_execution_enabled':False,
        'fingerprints':before,'protected_before':old,'history_before':history,
        'expected_stages':[s['name'] for s in specs],'stages':[]}
    STAGES.mkdir(exist_ok=True)
    try:
        for spec in specs:
            check_snapshot(args,before,stamp)
            print('MILESTONE 6D STAGE '+spec['name'],flush=True)
            try:report['stages'].append(run_stage(args,spec,STAGES))
            finally:REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        assert_unchanged(args,before)
        if protected_files()!=old or historical_integrity()!=history:
            raise RuntimeError('protected_history_or_state_changed')
        validate_complete(args,report,specs)
        rows=[t for s in report['stages'] for t in s['telemetry']['tests']]
        checks=sum(s.get('result',{}).get('browser_checks',0) for s in report['stages'][:-2])+126
        if checks!=998:raise RuntimeError('mandatory_browser_count_changed')
        report.update(offline_passed=True,full_milestone6_certification=True,python_tests=len(rows)+8,
            browser_renderer_checks=checks,completed_stages=len(specs),failures=0,errors=0,skips=0,
            timeouts=0,cleanup_errors=0,final_fingerprints=before,final_fingerprints_match=True,
            protected_unchanged=True,history_after=history,model_input_isolation='passed',
            learner_output_isolation='passed',source_revocation='passed',browser_destruction='passed')
    except BaseException as error:
        failed=STAGES/(spec['name']+'.json') if 'spec' in locals() else None
        if failed and failed.exists() and (not report['stages'] or report['stages'][-1]['name']!=spec['name']):
            record=json.loads(failed.read_text())
            if record.get('snapshot')==binding:report['failed_stage']=record
        report['failure']=trace_frames(error)
        raise
    finally:REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return report


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True)
    cli.add_argument('--poppler',type=Path,required=True)
    report=certify(cli.parse_args())
    print(json.dumps({k:report[k] for k in ('offline_passed','python_tests','browser_renderer_checks',
        'completed_stages','real_state_activation_permitted','live_activation_permitted')}),flush=True)
    return 0


if __name__=='__main__':raise SystemExit(main())
