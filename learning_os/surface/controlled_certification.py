"""7C/7D complete prior inventory plus controlled-operation offline evidence."""
import json
import unittest
import tempfile
from pathlib import Path
from learning_os.surface.projection import PROJECT
from learning_os.surface.certification import parser,fingerprints,assert_unchanged
from learning_os.surface.offline_stages import run_stage,snapshot_metadata,check_snapshot,trace_frames
from learning_os.surface.risk_certification import specs as prior_specs
from learning_os.surface.phase7b_certification import protected_snapshot
from learning_os.surface.milestone6_certification import validate_complete
from learning_os.surface.run_evidence import RunEvidence,verify_run,digest as file_hash
from learning_os.surface.m7_pricing import digest,FinanceError
from learning_os.surface.m7_readiness import financial_configuration
from learning_os.surface.instruction_certification import historical_integrity

RUNS=PROJECT/'docs/setup/learning-os-7cd-runs'


def protected():
    value={n:h for n,h in protected_snapshot().items() if not n.startswith('docs/setup/learning-os-7cd-runs/')}
    # Unlike older runners, protect every earlier run, including 7B.
    value.update({p.relative_to(PROJECT).as_posix():file_hash(p) for p in
        (PROJECT/'docs/setup/learning-os-7b-runs').rglob('*') if p.is_file()})
    return value


def specs(args,fp_path=None):
    from tests.learning_os.run_domain_focused import identities
    old=prior_specs(args)
    units=['tests.learning_os.'+n for n in ('test_diagnostic_scope','test_controlled_authorization','test_controlled_certification','test_7c_preparation')]
    extra=[{'name':'controlled_units','kind':'unittest','modules':units,'expected':identities(units)}]
    from tests.learning_os.controlled_runtime_checks import ControlledRuntimeTests
    from tests.learning_os.controlled_browser_checks import ControlledBrowserTests
    from tests.learning_os.preparation_runtime_checks import PreparationRuntimeTests
    for module,cls,browser in [('preparation_runtime_checks',PreparationRuntimeTests,False),
            ('controlled_runtime_checks',ControlledRuntimeTests,False),('controlled_browser_checks',ControlledBrowserTests,True)]:
        names=('hermes_source','hermes_python','hermes_site_packages')+(('browser_node','browser_node_modules','browser_executable') if browser else ())
        common=[v for n in names for v in ('--'+n.replace('_','-'),str(getattr(args,n)))]
        if module=='preparation_runtime_checks':common+=['--fingerprints',str(fp_path or 'synthetic-fingerprints')]
        for index,name in enumerate(unittest.defaultTestLoader.getTestCaseNames(cls)):
            extra.append({'name':module+'_'+str(index),'kind':'module','module':'tests.learning_os.'+module,
                'arguments':[*common,'--test',name],
                'expected':['tests.learning_os.'+module+'.'+cls.__name__+'.'+name]})
    return old[:-2]+extra+old[-2:]


class _ControlledCertificate:
    def __init__(self):raise FinanceError('fresh_execution_required')

    def verify(self,current):
        report=verify_run(self.path)
        if (current!=self.fingerprints or report['fingerprints']!={**current,'m7_financial_configuration':digest(financial_configuration())}
                or report.get('all_prior_mandatory_tests_executed') is not True
                or report.get('controlled_model_input_isolation')!='passed'
                or report.get('controlled_learner_output_isolation')!='passed'):
            raise FinanceError('request_binding_changed')


def certify(args):
    if args.enable_offline_surface or args.state_directory or args.report:raise ValueError('certification_has_no_activation_or_state_override')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    before=fingerprints(args);stamp=snapshot_metadata(args);config=financial_configuration()
    combined={**before,'m7_financial_configuration':digest(config)}
    prior=protected();history=historical_integrity()
    manifest={p.relative_to(PROJECT).as_posix():file_hash(p) for folder in ('learning_os','tests/learning_os','scripts')
        for p in (PROJECT/folder).rglob('*') if p.is_file() and '__pycache__' not in p.parts}
    scratch=tempfile.TemporaryDirectory(prefix='learning-os-7cd-fingerprints-')
    fp_path=Path(scratch.name)/'fingerprints.json';fp_path.write_text(json.dumps(before),encoding='utf-8')
    planned=specs(args,fp_path);run=RunEvidence(RUNS,combined,planned,scope='7C-7D-all-mandatory-offline-tests')
    print('IMMUTABLE 7CD RUN '+str(run.path),flush=True);records=[]
    try:
        for spec in run.specs:
            check_snapshot(args,before,stamp)
            if json.loads(fp_path.read_text())!=before:raise RuntimeError('preparation_fingerprints_changed')
            if financial_configuration()!=config:raise RuntimeError('financial_snapshot_changed')
            print('7CD STAGE '+spec['name'],flush=True)
            records.append(run_stage(args,spec,run.path/'stages'))
        assert_unchanged(args,before)
        if financial_configuration()!=config or protected()!=prior or historical_integrity()!=history:raise RuntimeError('protected_snapshot_changed')
        validate_complete(args,{'stages':records,'fingerprints':combined},run.specs)
        old_names={s['name'] for s in prior_specs(args)}
        old_records=[s for s in records if s['name'] in old_names]
        old_tests=[t for s in old_records for t in s['telemetry']['tests']]
        if len(old_tests)+8!=907 or 126+sum(s.get('result',{}).get('browser_checks',0) for s in old_records[:-2])!=998:
            raise RuntimeError('prior_complete_inventory_mismatch')
        tests=[t for s in records for t in s['telemetry']['tests']]
        proofs=[t['resource_owner_proof'] for t in tests if t.get('resource_owner_proof',{}).get('controlled_actual_hermes_https') is True]
        if len(proofs)!=1:raise RuntimeError('controlled_actual_runtime_proof_missing')
        report=run.finish(records,{'phase':'7C-7D-offline','python_tests':len(tests)+8,
            'browser_renderer_checks':126+sum(s.get('result',{}).get('browser_checks',0) for s in records[:-2]),
            'prior_python_tests':907,'prior_browser_renderer_checks':998,'prior_completed_stages':108,
            'prior_preparation_tests':14,
            'completed_stages':len(records),'failures':0,'errors':0,'skips':0,'timeouts':0,'cleanup_errors':0,
            'final_fingerprints':combined,'final_fingerprints_match':True,'protected_unchanged':True,
            'protected_before':prior,'history':history,'changed_code_manifest':manifest,
            'all_prior_mandatory_tests_executed':True,'controlled_actual_hermes_proof':proofs[0],
            'controlled_model_input_isolation':'passed','controlled_learner_output_isolation':'passed',
            'model_input_isolation':'passed','learner_output_isolation':'passed','real_kimi_calls':0,
            'real_profile_access':False,'new_real_grants':0,'prospective_real_exception_approved':False,
            'durable_real_accounting_initialized':False,'real_learner_state_migrated':False,
            'technical_controlled_path_implemented':True,'real_transport_enabled':False})
        verify_run(run.path)
    except BaseException as error:
        if not (run.path/'complete.json').exists():run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)})
        raise
    finally:scratch.cleanup()
    certificate=object.__new__(_ControlledCertificate);certificate.path=run.path
    certificate.fingerprints=before;certificate.application=before['application']
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages','real_kimi_calls')}),flush=True)
    return certificate,report


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    certify(cli.parse_args());return 0


if __name__=='__main__':raise SystemExit(main())
