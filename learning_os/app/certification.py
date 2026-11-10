"""Exhaustive offline application release; old evidence cannot mint authority."""
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.projection import PROJECT
from learning_os.surface.controlled_certification import specs as prior_specs, protected
from learning_os.surface.certification import parser
from learning_os.surface.offline_stages import run_stage, snapshot_metadata, check_snapshot, trace_frames
from learning_os.surface.run_evidence import RunEvidence, digest
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.surface.milestone6_certification import validate_complete
from learning_os.app.release import current_fingerprints, _executed_certificate

RUNS=PROJECT/'docs/setup/learning-os-v1-runs'


def specs(args,fp_path=None):
    import copy
    args=copy.copy(args)
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    from tests.learning_os.run_domain_focused import identities
    from tests.learning_os.workspace_browser_checks import WorkspaceBrowserTests
    old=prior_specs(args,fp_path)
    units=['tests.learning_os.'+n for n in ('test_release_seal','test_app_profiles','test_workspace','test_app_release','test_app_browser_integrity','test_app_certification','test_app_permit','test_app_desktop','test_app_widgets','test_app_tasks','test_stage_diagnostics','test_extended_packs',
        'test_v1_storage','test_source_pages','test_source_library','test_source_access','test_library_review','test_library_session','test_library_surface','test_grounding','test_reviewed_grounding','test_grounding_review','test_trusted_retry','test_derived_practice','test_review_lifecycle','test_review_surface')]
    additional=[{'name':'offline_application_units','kind':'unittest','modules':units,'expected':identities(units)}]
    common=[v for name in ('hermes_source','hermes_python','hermes_site_packages','browser_node','browser_node_modules','browser_executable')
            for v in ('--'+name.replace('_','-'),str(getattr(args,name)))]
    for index,name in enumerate(unittest.defaultTestLoader.getTestCaseNames(WorkspaceBrowserTests)):
        additional.append({'name':'workspace_browser_'+str(index),'kind':'module',
            'module':'tests.learning_os.workspace_browser_checks','arguments':[*common,'--test',name],
            'expected':['tests.learning_os.workspace_browser_checks.WorkspaceBrowserTests.'+name]})
    from tests.learning_os.library_runtime_checks import LibraryRuntimeTests
    from tests.learning_os.library_browser_checks import LibraryBrowserTests
    from tests.learning_os.library_intake_browser_checks import LibraryIntakeBrowserTests
    from tests.learning_os.grounding_browser_checks import GroundingBrowserTests
    from tests.learning_os.derived_browser_checks import DerivedBrowserTests
    from tests.learning_os.review_browser_checks import ReviewBrowserTests
    from tests.learning_os.legacy_sync_browser_checks import LegacySyncBrowserTests
    for module,cls,browser in [('library_runtime_checks',LibraryRuntimeTests,False),
            ('library_browser_checks',LibraryBrowserTests,True),('library_intake_browser_checks',LibraryIntakeBrowserTests,True),
            ('grounding_browser_checks',GroundingBrowserTests,True),('derived_browser_checks',DerivedBrowserTests,True),
            ('review_browser_checks',ReviewBrowserTests,True),('legacy_sync_browser_checks',LegacySyncBrowserTests,True)]:
        arguments=common if browser else common[:6]
        for index,name in enumerate(unittest.defaultTestLoader.getTestCaseNames(cls)):
            additional.append({'name':module+'_'+str(index),'kind':'module',
                'module':'tests.learning_os.'+module,'arguments':[*arguments,'--test',name],
                'expected':['tests.learning_os.'+module+'.'+cls.__name__+'.'+name]})
    # Catch changed-surface regressions before the lengthy provider inventory.
    # Every old stage still executes once, with identical tests and deadlines;
    # the two renderer aggregates remain last for the existing accounting gate.
    early=[s for s in old[:-2] if s['name']=='original' or s['name'].startswith('session_browser_checks_')]
    rest=[s for s in old[:-2] if s not in early]
    return early+additional+rest+old[-2:]


def _protected():
    value=protected()
    for folder in ('docs/setup/learning-os-7cd-runs','docs/setup/learning-os-v1-runs'):
        value.update({p.relative_to(PROJECT).as_posix():digest(p)
                      for p in (PROJECT/folder).rglob('*') if p.is_file()})
    return value


def protected_mismatches(preserved):
    """Retain exact protected-file failures, never file contents or values."""
    changed=[]
    for name,before in preserved.items():
        path=PROJECT/name
        try:after=digest(path) if path.is_file() else None
        except OSError:after=None
        if after!=before:
            changed.append({'path':name,'expected_sha256':before,'actual_sha256':after})
    return changed


def execute_stages(args,run,base,stamp,path,*,records=None,failed=None):
    """Attempt independent stages once; any failure still denies the release.

    Continue only after proven child/handle/scratch cleanup, so one failed
    browser assertion cannot hide unrelated mandatory regressions. Snapshot
    changes, cancellation and uncertain cleanup always stop immediately.
    """
    records=[] if records is None else records
    failed=[] if failed is None else failed
    for spec in run.specs:
        check_snapshot(args,base,stamp)
        if json.loads(path.read_text())!=base:raise RuntimeError('release_preparation_snapshot_changed')
        print('APPLICATION STAGE '+spec['name'],flush=True)
        try:record=run_stage(args,spec,run.path/'stages')
        except Exception as error:
            evidence=run.path/'stages'/(spec['name']+'.json')
            if not evidence.is_file():raise
            record=json.loads(evidence.read_bytes())
            failed.append({'stage':spec['name'],'failure':trace_frames(error)})
            records.append(record)
            if (record.get('remaining_pids')!=[] or record.get('scratch_removed') is not True
                    or any(key in record for key in ('cleanup_error','handle_error','join_error','unexpected_descendants'))):
                raise RuntimeError('release_cleanup_incomplete') from error
            print('APPLICATION STAGE FAILED '+spec['name']+'; release remains denied',flush=True)
        else:records.append(record)
    return records,failed


def certify(args):
    if args.enable_offline_surface or args.report or args.state_directory:
        raise ValueError('release_has_no_live_or_state_override')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal';args.app_release=True
    before=current_fingerprints(args)
    base={k:v for k,v in before.items() if k not in ('release_configuration','m7_financial_configuration')}
    stamp=snapshot_metadata(args);preserved=_protected();history=historical_integrity()
    scratch=tempfile.TemporaryDirectory(prefix='learning-os-v1-fingerprints-')
    path=Path(scratch.name)/'fingerprints.json';path.write_text(json.dumps(base),encoding='utf-8')
    run=RunEvidence(RUNS,before,specs(args,path),scope='offline-windows-workspace-release')
    print('IMMUTABLE OFFLINE APPLICATION RUN '+str(run.path),flush=True)
    records=[];failed=[]
    try:
        records,failed=execute_stages(args,run,base,stamp,path,records=records,failed=failed)
        if current_fingerprints(args)!=before:raise RuntimeError('release_snapshot_changed')
        # Compare all prior files, excluding only this newly allocated run.
        changes=protected_mismatches(preserved)
        if changes:
            run.write('protected-mismatch.json',{'files':changes})
            raise RuntimeError('protected_evidence_changed')
        if historical_integrity()!=history:raise RuntimeError('historical_journal_changed')
        if failed:
            run.write('failed-stages.json',{'failures':failed,'attempted_stages':len(records),
                'passed_stages':len(records)-len(failed),'final_fingerprints':before,
                'release_issued':False,'real_kimi_calls':0})
            raise RuntimeError('release_required_stages_failed')
        validate_complete(args,{'stages':records,'fingerprints':before},run.specs)
        names={s['name'] for s in prior_specs(args)}
        old=[r for r in records if r['name'] in names]
        if (len(old)!=124 or sum(len(r['telemetry']['tests']) for r in old)+8!=957
                or 126+sum(r.get('result',{}).get('browser_checks',0) for r in old[:-2])!=1149):
            raise RuntimeError('previous_mandatory_inventory_incomplete')
        tests=[t for r in records for t in r['telemetry']['tests']]
        report=run.finish(records,{
            'offline_application_passed':True,'all_prior_mandatory_tests_executed':True,
            'python_tests':len(tests)+8,'browser_renderer_checks':126+sum(r.get('result',{}).get('browser_checks',0) for r in records[:-2]),
            'completed_stages':len(records),'prior_python_tests':957,'prior_browser_renderer_checks':1149,
            'failures':0,'errors':0,'skips':0,'timeouts':0,'cleanup_errors':0,
            'final_fingerprints':before,'model_input_isolation':'passed','learner_output_isolation':'passed',
            'source_revocation':'passed','owned_browser_destruction':'passed',
            'protected_unchanged':True,'protected_before':preserved,'historical_journals_unchanged':True,
            'real_kimi_calls':0,'real_profile_access':False,'real_learner_state_migrated':False,
            'new_real_grants':0,'real_transport_enabled':False,'full_v1_acceptance':False})
        return _executed_certificate(run.path,args,before),report
    except BaseException as error:
        if not (run.path/'complete.json').exists():
            run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)-len(failed),
                'attempted_stages':len(records),'failed_stages':[f['stage'] for f in failed],
                'protected_before':preserved})
        raise
    finally:
        scratch.cleanup()


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    cli.add_argument('--build-offline-release',action='store_true')
    args=cli.parse_args();certificate,report=certify(args)
    if args.build_offline_release:
        from learning_os.app.release import issue_release
        issue_release(certificate,args)
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages','full_v1_acceptance')}))
    return 0


if __name__=='__main__':raise SystemExit(main())
