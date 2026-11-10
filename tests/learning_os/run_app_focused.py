"""Immutable focused application checkpoint, never release/activation authority."""
from pathlib import Path
from learning_os.surface.certification import parser
from learning_os.surface.offline_stages import run_stage,snapshot_metadata,check_snapshot,trace_frames
from learning_os.surface.run_evidence import RunEvidence,digest
from learning_os.surface.projection import PROJECT
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.app.release import current_fingerprints
from learning_os.app.certification import specs,_protected

SELECTED={'original','offline_application_units','test_surface_activation','test_catalog_session',
    'test_catalog_launcher','test_domain_packages','test_domain_integration','test_instruction_selection',
    'test_programming_boundary','test_offline_stages','test_run_evidence','test_milestone6_certification',
    'test_phase7a_certification','test_latency'}


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    args=cli.parse_args()
    if args.enable_offline_surface or args.report or args.state_directory:raise ValueError('focused_has_no_activation')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal';args.app_release=True
    planned=[];selected=set()
    for spec in specs(args):
        if (spec['name'] in SELECTED or spec['name'].startswith(('workspace_browser_','library_runtime_checks_','library_browser_checks_','library_intake_browser_checks_','grounding_browser_checks_','derived_browser_checks_','review_browser_checks_','legacy_sync_browser_checks_'))
                or spec.get('expected') in (
                    ['tests.learning_os.catalog_browser_checks.CatalogBrowserTests.test_A_cards_and_domain_forms'],
                    ['tests.learning_os.catalog_browser_checks.CatalogBrowserTests.test_J_failed_mock_keeps_progress_private_and_switchable'])):
            planned.append(spec);selected.add(spec['name'])
    # Some legacy units belong to a grouped stage. Add them explicitly without
    # duplicating any test already selected from the closed mandatory inventory.
    from tests.learning_os.run_domain_focused import identities
    remaining=SELECTED-selected-{'original','offline_application_units'}
    if remaining:
        units=['tests.learning_os.'+name for name in sorted(remaining)]
        planned.insert(1,{'name':'focused_legacy_units','kind':'unittest','modules':units,'expected':identities(units)})
    before=current_fingerprints(args)
    base={k:v for k,v in before.items() if k not in ('release_configuration','m7_financial_configuration')}
    stamp=snapshot_metadata(args);protected=_protected();history=historical_integrity()
    run=RunEvidence(PROJECT/'docs/setup/learning-os-v1-focused-runs',before,planned,scope='V1-focused-checkpoint-not-release')
    print('FOCUSED IMMUTABLE RUN '+str(run.path),flush=True);records=[]
    try:
        for spec in run.specs:
            check_snapshot(args,base,stamp)
            print('FOCUSED STAGE '+spec['name'],flush=True)
            records.append(run_stage(args,spec,run.path/'stages'))
        if current_fingerprints(args)!=before:raise RuntimeError('focused_snapshot_changed')
        if historical_integrity()!=history or any(not (PROJECT/p).is_file() or digest(PROJECT/p)!=h for p,h in protected.items()):
            raise RuntimeError('protected_history_changed')
        report=run.finish(records,{'python_tests':8+sum(len(r['telemetry']['tests']) for r in records),
            'browser_renderer_checks':sum(r.get('result',{}).get('browser_checks',0) for r in records),
            'completed_stages':len(records),'failures':0,'errors':0,'skips':0,'timeouts':0,'cleanup_errors':0,
            'final_fingerprints':before,'protected_unchanged':True,'historical_journals_unchanged':True,
            'real_kimi_calls':0,'real_profile_access':False,'real_learner_state_migrated':False,
            'real_transport_enabled':False,'new_real_grants':0,'release_issued':False,
            'all_prior_mandatory_tests_executed':False,'full_v1_acceptance':False})
        print({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages')},flush=True)
    except BaseException as error:
        if not (run.path/'complete.json').exists():
            run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)})
        raise
    return 0


if __name__=='__main__':raise SystemExit(main())
