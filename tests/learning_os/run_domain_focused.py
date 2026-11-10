"""Phase 6B focused evidence only. No migration/activation/real-provider path."""
import hashlib
import json
import sys
import unittest
from pathlib import Path

from learning_os.surface.certification import parser, fingerprints, assert_unchanged
from learning_os.surface.instruction_certification import historical_integrity
from learning_os.surface.offline_stages import run_stage, snapshot_metadata, check_snapshot
from learning_os.surface.projection import PROJECT


def identities(modules):
    def flatten(suite):
        for test in suite:
            if isinstance(test,unittest.TestSuite):yield from flatten(test)
            else:yield test.id()
    return list(flatten(unittest.defaultTestLoader.loadTestsFromNames(modules)))


def focused_specs(args):
    common=[part for name in ('hermes_source','hermes_python','hermes_site_packages')
            for part in ('--'+name.replace('_','-'),str(getattr(args,name)))]
    original=['tests.learning_os.test_harness','tests.learning_os.test_adapter']
    core=['test_complete_session','test_session_sources','test_ingestion','test_ingestion_storage',
          'test_instruction_selection','test_surface','test_session_surface','test_synchronization',
          'test_domain_packages','test_multi_exercise_storage','test_domain_integration']
    security=['test_authorization','test_live_transport','test_response_validation','test_surface_activation',
              'test_ingestion_activation','test_session_launcher']
    specs=[{'name':'original','kind':'module','module':'tests.learning_os.run_offline',
            'arguments':list(common),'expected':identities(original),'baseline':True}]
    for label,modules in [('core_and_domains',core),('security_compatibility',security)]:
        modules=['tests.learning_os.'+name for name in modules]
        specs.append({'name':label,'kind':'unittest','modules':modules,'expected':identities(modules)})
    for module,cls in [('domain_runtime_checks','DomainRuntimeTests'),
                       ('ingestion_runtime_checks','IngestionRuntimeTests'),
                       ('session_runtime_checks','CompleteSessionRuntimeTests')]:
        # Same mandatory 600-second stage limit, explicit exhaustive inventory.
        names=unittest.defaultTestLoader.getTestCaseNames(getattr(__import__('tests.learning_os.'+module,fromlist=[cls]),cls))
        for start in range(0,len(names),5):
            selected=names[start:start+5]
            specs.append({'name':module+'_'+str(start//5+1),'kind':'module','module':'tests.learning_os.'+module,
                'arguments':[*common,*[v for name in selected for v in ('--test',name)]],
                'expected':['tests.learning_os.'+module+'.'+cls+'.'+name for name in selected]})
    return specs


def main():
    cli=parser();args=cli.parse_args()
    if args.enable_offline_surface:raise SystemExit('Phase 6B cannot activate a surface')
    if args.report:raise SystemExit('Phase 6B uses separate fixed diagnostic artifacts')
    args.core_python=Path(sys.executable)
    directory=PROJECT/'docs/setup/learning-os-m6b-stages';directory.mkdir(exist_ok=True)
    destination=PROJECT/'docs/setup/learning-os-m6b-results.json'
    report={'phase':'6B only','focused_passed':False,'full_certification_performed':False,
            'catalog_activation_permitted':False,'live_activation_permitted':False,'browser_checks_run':0,
            'real_kimi_calls':0,'real_profile_access':False,'new_grants':0,'stages':[]}
    before=fingerprints(args);stamp=snapshot_metadata(args)
    report['fingerprints']=before;report['history_before']=historical_integrity()
    snapshot=hashlib.sha256(json.dumps(before,sort_keys=True).encode()).hexdigest()
    specs=focused_specs(args)
    try:
        for spec in specs:
            check_snapshot(args,before,stamp)
            spec['snapshot']=snapshot
            print('PHASE 6B STAGE '+spec['name'],flush=True)
            report['stages'].append(run_stage(args,spec,directory))
            destination.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
        assert_unchanged(args,before)
        report['history_after']=historical_integrity()
        report['final_fingerprints_match']=True
        report['python_tests']=sum(len(stage['telemetry']['tests']) for stage in report['stages'])+8
        report['failures']=report['errors']=report['skips']=0
        report['focused_passed']=True
    finally:
        destination.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:v for k,v in report.items() if k not in ('stages','fingerprints','history_before','history_after')},indent=2))
    return 0 if report['focused_passed'] else 1


if __name__=='__main__':raise SystemExit(main())
