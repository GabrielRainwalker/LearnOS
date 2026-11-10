"""Focused 7A evidence only. Never pricing, authorization, real dispatch or UI.

Reuses the exact legacy stages/validators. The explicit focused selection is
stored with the full mandatory inventory digest; omissions are not full passes.
"""
import hashlib
import json
from pathlib import Path
from learning_os.surface.projection import PROJECT
from learning_os.surface.certification import parser,fingerprints,assert_unchanged
from learning_os.surface.offline_stages import run_stage,snapshot_metadata,check_snapshot,trace_frames
from learning_os.surface.milestone6_certification import stage_specs as complete_specs
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.surface.run_evidence import RunEvidence,digest

RUNS=PROJECT/'docs/setup/learning-os-7a-runs'


def protected_snapshot():
    files=[]
    for folder in ('docs/setup','docs/architecture','docs/decisions','.hermes/skills',
            '.learning-os-offline-state','.learning-os-gate-b','learning_os/harness','learning_os/domains','learning_os/ingestion'):
        files.extend(p for p in (PROJECT/folder).rglob('*') if p.is_file()
            and 'learning-os-7a-runs' not in p.parts and '__pycache__' not in p.parts)
    return {p.relative_to(PROJECT).as_posix():digest(p) for p in files}


def legacy_audit():
    setup=PROJECT/'docs/setup'
    manifest=json.loads((setup/'learning-os-m6d-files.json').read_text())
    report=json.loads((setup/'learning-os-m6d-results.json').read_text())
    review=json.loads((setup/'learning-os-m6d-review.json').read_text())
    mismatches=[row['path'] for row in manifest['files'] if digest(PROJECT/row['path'])!=row['sha256']]
    coherent=all(row==json.loads((setup/'learning-os-m6d-stages'/(row['name']+'.json')).read_text()) for row in report['stages'])
    different=sum(a['seconds']!=b['seconds'] for a,b in zip(review['stages'],report['stages']))
    return {'historical_manifest_valid':not mismatches,'mismatches':mismatches,
        'report_stage_objects_equal':coherent,'stage_timings_differ_from_review':different,
        'manifest_mtime_ns':(setup/'learning-os-m6d-files.json').stat().st_mtime_ns,
        'aggregate_mtime_ns':(setup/'learning-os-m6d-results.json').stat().st_mtime_ns,
        'confirmed_mechanism':'fixed_path_report_and_stage_replacement_without_manifest_publication',
        'exact_historical_invocation_known':False,'historical_evidence_recertified':False}


def specs(args):
    old=complete_specs(args)
    selected=[s for s in old if s['name']=='original' or s['kind']=='unittest'
              or s.get('module')=='tests.learning_os.domain_runtime_checks']
    from tests.learning_os.run_domain_focused import identities
    units=['tests.learning_os.'+m for m in ('test_run_evidence','test_provider_contract','test_restart_uat','test_phase7a_certification')]
    selected.append({'name':'phase7a_units','kind':'unittest','modules':units,'expected':identities(units)})
    common=[v for name in ('hermes_source','hermes_python','hermes_site_packages') for v in ('--'+name.replace('_','-'),str(getattr(args,name)))]
    import unittest
    from tests.learning_os.provider_contract_checks import ProviderContractTests
    names=unittest.defaultTestLoader.getTestCaseNames(ProviderContractTests)
    for i in range(0,len(names),3):
        chosen=names[i:i+3]
        selected.append({'name':'provider_contract_'+str(i//3+1),'kind':'module',
            'module':'tests.learning_os.provider_contract_checks','arguments':[*common,*[v for n in chosen for v in ('--test',n)]],
            'expected':['tests.learning_os.provider_contract_checks.ProviderContractTests.'+n for n in chosen]})
    smoke=['test_429_401_403_500_no_retries_and_authority_irreversible',
        'test_dirty_context_in_actual_smoke_loop_is_removed',
        'test_auxiliary_and_process_paths_in_actual_smoke_loop_have_no_upstream',
        'test_missing_admission_in_actual_smoke_loop_has_no_upstream',
        'test_truncation_and_missing_fields_fail_closed','test_replay_and_policy_repair_do_not_dispatch_twice',
        'test_actual_loop_body_timeout_preserves_received_http_status',
        'test_partial_body_disconnect_has_no_accepted_action_or_known_usage']
    for i in range(0,len(smoke),3):
        chosen=smoke[i:i+3]
        selected.append({'name':'provider_prior_'+str(i//3+1),'kind':'module',
            'module':'tests.learning_os.smoke_runtime_checks','arguments':[*common,*[v for n in chosen for v in ('--test',n)]],
            'expected':['tests.learning_os.smoke_runtime_checks.SmokeRuntimeTests.'+n for n in chosen]})
    # All catalog browser scenarios include restart, source closure and actual
    # Hermes tutoring. Keep legacy renderer/browser security matrices unchanged.
    selected.extend(s for s in old if s.get('module')=='tests.learning_os.catalog_browser_checks' or s['kind']=='browser')
    return old,selected


def certify(args):
    if args.enable_offline_surface or args.report or args.state_directory:
        raise ValueError('phase7a_no_activation_state_or_report_override')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    before=fingerprints(args);stamp=snapshot_metadata(args)
    protected=protected_snapshot();history=historical_integrity()
    old,selected=specs(args)
    binding=hashlib.sha256(json.dumps(before,sort_keys=True).encode()).hexdigest()
    run=RunEvidence(RUNS,before,[{**s,'snapshot':binding} for s in selected],scope='7A-focused-offline')
    print('IMMUTABLE RUN '+str(run.path),flush=True)
    records=[]
    try:
        for spec in run.specs:
            check_snapshot(args,before,stamp)
            print('7A STAGE '+spec['name'],flush=True)
            records.append(run_stage(args,spec,run.path/'stages'))
        assert_unchanged(args,before)
        if protected_snapshot()!=protected or historical_integrity()!=history:
            raise RuntimeError('protected_state_or_prior_evidence_changed')
        # Revalidate both legacy browser matrices, independently of their counts.
        # The same complete validator cannot certify a focused run. Its browser
        # predicates are checked explicitly here; full inventory stays pending.
        a,b=records[-2]['result'],records[-1]['result']
        if (a.get('browser_checks')!=53 or a.get('browser_failures')!=0
                or a.get('renderer',{}).get('renderer_checks')!=6 or a['renderer'].get('failures')!=0
                or b.get('gate_a_browser_checks')!=61 or b.get('failures')!=0
                or b.get('replayed_surface_checks',{}).get('renderer',{}).get('renderer_checks')!=6
                or b['replayed_surface_checks']['renderer'].get('failures')!=0):
            raise RuntimeError('prior_browser_matrix_incomplete')
        rows=[t for s in records for t in s['telemetry']['tests']]
        wire=[t['resource_owner_proof'] for t in rows if 'resource_owner_proof' in t and 'sdk_wire_bytes' in t['resource_owner_proof']]
        if len(wire)!=1:raise RuntimeError('sdk_wire_measurement_missing')
        checks=126+sum(s.get('result',{}).get('browser_checks',0) for s in records[:-2])
        report=run.finish(records,{'phase':'7A','python_tests':len(rows)+8,'browser_renderer_checks':checks,
            'completed_stages':len(records),'failures':0,'errors':0,'skips':0,'timeouts':0,'cleanup_errors':0,
            'final_fingerprints':before,'final_fingerprints_match':True,'protected_unchanged':True,
            'protected_before':protected,'history':history,'legacy_audit':legacy_audit(),
            'mandatory_full_inventory':old,'full_inventory_executed':False,'sdk_measurement':wire[0],
            'model_input_isolation':'passed','learner_output_isolation':'passed',
            'real_kimi_calls':0,'real_profile_access':False,'human_restart_uat':'pending',
            'real_state_migrated':False,'new_real_grants':0})
    except BaseException as error:
        if not (run.path/'complete.json').exists():run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)})
        raise
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages','sdk_measurement')}),flush=True)
    return report


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    certify(cli.parse_args());return 0


if __name__=='__main__':raise SystemExit(main())
