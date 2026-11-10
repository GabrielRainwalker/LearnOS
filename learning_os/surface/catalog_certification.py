"""Phase 6C focused certification; only temporary development activation."""
import hashlib
import json
import unittest
from learning_os.surface.certification import fingerprints,assert_unchanged
from learning_os.surface.offline_stages import run_stage,snapshot_metadata,check_snapshot,trace_frames
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.surface.projection import PROJECT

REPORT=PROJECT/'docs/setup/learning-os-m6c-results.json'
STAGES=PROJECT/'docs/setup/learning-os-m6c-stages'


class _FocusedCatalogCertificate:
    """Never serialized or loaded from report files; minted after fresh stages."""
    def __init__(self,fingerprints):self.fingerprints=fingerprints


def stage_specs(args):
    from tests.learning_os.run_domain_focused import focused_specs,identities
    result=focused_specs(args)
    units=['tests.learning_os.test_catalog_session','tests.learning_os.test_catalog_launcher']
    result.append({'name':'catalog_units','kind':'unittest','modules':units,'expected':identities(units)})
    common=[value for name in ('hermes_source','hermes_python','hermes_site_packages')
            for value in ('--'+name.replace('_','-'),str(getattr(args,name)))]
    browsers=[v for name in ('browser_node','browser_node_modules','browser_executable')
              for v in ('--'+name.replace('_','-'),str(getattr(args,name)))]
    for module,cls,size,pdf in [('catalog_browser_checks','CatalogBrowserTests',2,False),
            ('session_browser_checks','CompleteBrowserTests',5,False),
            ('ingestion_browser_checks','IngestionBrowserTests',5,True),
            ('synchronization_browser_checks','SynchronizationBrowserTests',1,True),
            ('latency_browser_checks','LatencyBrowserTests',1,True),
            ('synchronization_runtime_checks','SynchronizationRuntimeTests',1,None),
            ('synchronization_second_runtime_checks','SynchronizationSecondRuntimeTests',1,None)]:
        names=unittest.defaultTestLoader.getTestCaseNames(getattr(__import__('tests.learning_os.'+module,fromlist=[cls]),cls))
        for start in range(0,len(names),size):
            selected=names[start:start+size]
            result.append({'name':module+'_'+str(start//size+1),'kind':'module','module':'tests.learning_os.'+module,
                'arguments':[*common,*(browsers if pdf is not None else []),*(['--poppler',str(args.poppler)] if pdf else []),
                    *[v for name in selected for v in ('--test',name)]],
                'expected':['tests.learning_os.'+module+'.'+cls+'.'+name for name in selected]})
    paths={name:str(getattr(args,name)) for name in ('hermes_source','hermes_python','hermes_site_packages',
        'browser_node','browser_node_modules','browser_executable')}
    for kind in ('original','forwarded'):
        result.append({'name':'browser_'+kind,'kind':'browser','browser_kind':kind,'paths':paths,'expected':[]})
    return result


def preserved_evidence():
    from learning_os.surface.ingestion_certification import baseline_hashes
    files=[p for prefix in ('learning-os-m6a','learning-os-m6b') for p in (PROJECT/'docs/setup').glob(prefix+'*') if p.is_file()]
    files+=list((PROJECT/'docs/setup/learning-os-m6b-stages').glob('*.json'))
    return {**baseline_hashes(),**{str(p.relative_to(PROJECT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in files}}


def certify(args, *, immutable_root=None):
    if args.enable_offline_surface or args.report:raise RuntimeError('catalog_legacy_activation_refused')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    before=fingerprints(args);stamp=snapshot_metadata(args);old=preserved_evidence()
    snapshot=hashlib.sha256(json.dumps(before,sort_keys=True).encode()).hexdigest()
    specs=stage_specs(args)
    report={'phase':'6C only','focused_passed':False,'full_6d_certification':False,'v4_real_state_activation':False,
        'temporary_development_permitted':False,'live_activation_permitted':False,'real_kimi_calls':0,
        'real_profile_access':False,'new_grants':0,'fingerprints':before,'stages':[],
        'history_before':historical_integrity(),'preserved_evidence_before':old,
        'expected_stages':[s['name'] for s in specs]}
    run=None;stages_path=STAGES
    if immutable_root is not None:
        from learning_os.surface.run_evidence import RunEvidence
        run=RunEvidence(immutable_root,before,[{**s,'snapshot':snapshot} for s in specs],scope='catalog-restart-UAT')
        specs=run.specs;stages_path=run.path/'stages'
    else:STAGES.mkdir(exist_ok=True)
    try:
        for spec in specs:
            check_snapshot(args,before,stamp);spec={**spec,'snapshot':snapshot}
            print('PHASE 6C STAGE '+spec['name'],flush=True)
            try:report['stages'].append(run_stage(args,spec,stages_path))
            finally:
                if run is None:REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        assert_unchanged(args,before)
        if preserved_evidence()!=old:raise RuntimeError('historical_evidence_changed')
        if [s['name'] for s in report['stages']]!=report['expected_stages']:raise RuntimeError('catalog_stage_missing')
        rows=[r for stage in report['stages'] for r in stage['telemetry']['tests']]
        if len({r['id'] for r in rows})!=len(rows):raise RuntimeError('duplicate_test_inventory')
        # Exact old renderer/security checks are mandatory; not an approximate count.
        first,second=report['stages'][-2]['result'],report['stages'][-1]['result']
        if (first.get('browser_checks')!=53 or first.get('renderer',{}).get('renderer_checks')!=6
                or second.get('gate_a_browser_checks')!=61
                or second.get('replayed_surface_checks',{}).get('renderer',{}).get('renderer_checks')!=6):
            raise RuntimeError('prior_browser_inventory_incomplete')
        checks=sum(s.get('result',{}).get('browser_checks',0) for s in report['stages'][:-2])+126
        report.update(focused_passed=True,temporary_development_permitted=True,python_tests=len(rows)+8,
            browser_renderer_checks=checks,completed_stages=len(specs),failures=0,errors=0,skips=0,
            final_fingerprints_match=True,history_after=historical_integrity(),preserved_evidence_unchanged=True)
        if report['history_after']!=report['history_before']:raise RuntimeError('historical_journal_changed')
        if run is not None:
            details={k:v for k,v in report.items() if k not in ('stages','fingerprints','focused_passed',
                'live_activation_permitted','fourth_grant_permitted','real_state_activation_permitted')}
            details['final_fingerprints']=before
            run.finish(report['stages'],details)
            report['immutable_run_directory']=str(run.path)
    except BaseException as error:
        report['failure']=trace_frames(error)
        if run is not None and not (run.path/'complete.json').exists():run.write('failure.json',report['failure'])
        raise
    finally:
        if run is None:REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    return _FocusedCatalogCertificate(before),report
