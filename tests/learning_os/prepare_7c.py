"""Offline review packet and focused regression runner. No live entrypoints."""
import json
from pathlib import Path
import tempfile
import unittest

from learning_os.surface.certification import parser,fingerprints,assert_unchanged
from learning_os.surface.offline_stages import run_stage,snapshot_metadata,check_snapshot,trace_frames,inventory,stage_plan
from learning_os.surface.projection import PROJECT
from learning_os.surface.run_evidence import RunEvidence,verify_run,digest as file_hash
from learning_os.surface.m7_pricing import digest
from learning_os.surface.m7_accounting import historical_set,DURABLE_ROOT
from learning_os.surface.m7_readiness import financial_configuration
from tests.learning_os.test_7c_preparation import ROOT

RUNS=PROJECT/'docs/setup/learning-os-7c-preparation-runs'
BASELINE=PROJECT/'docs/setup/learning-os-risk-revision-runs/263110b323bd4036bf3d31d091a04eb2'


def inputs():
    roots=('learning_os','tests/learning_os','scripts','docs/setup','docs/architecture',
        'docs/decisions','.hermes/skills','.learning-os-gate-b','.learning-os-offline-state')
    result={p.relative_to(PROJECT).as_posix():file_hash(p) for n in roots for p in (PROJECT/n).rglob('*')
        if p.is_file() and '__pycache__' not in p.parts and not p.is_relative_to(RUNS)}
    result.update({n:file_hash(PROJECT/n) for n in ('.gitattributes','.gitignore')})
    return result


def specs(args,fp_path):
    from tests.learning_os.run_domain_focused import identities
    old=list(stage_plan(args,inventory(complete=True,ingestion=True),complete=True))
    modules=['tests.learning_os.'+n for n in ('test_m7_pricing','test_m7_accounting','test_m7_authorization',
        'test_phase7b_certification','test_m7_risk','test_risk_certification','test_7c_preparation')]
    result=[old[0],{'name':'preparation_financial_units','kind':'unittest','modules':modules,'expected':identities(modules)}]
    common=[v for n in ('hermes_source','hermes_python','hermes_site_packages')
        for v in ('--'+n.replace('_','-'),str(getattr(args,n)))]
    from tests.learning_os.m7_runtime_checks import M7RuntimeTests
    from tests.learning_os.risk_runtime_checks import RiskRuntimeTests
    from tests.learning_os.preparation_runtime_checks import PreparationRuntimeTests
    for module,cls in [('m7_runtime_checks',M7RuntimeTests),('risk_runtime_checks',RiskRuntimeTests),
            ('preparation_runtime_checks',PreparationRuntimeTests)]:
        methods=unittest.defaultTestLoader.getTestCaseNames(cls)
        arguments=[*common,*[v for n in methods for v in ('--test',n)]]
        if module=='preparation_runtime_checks':arguments+=['--fingerprints',str(fp_path)]
        result.append({'name':module,'kind':'module','module':'tests.learning_os.'+module,'arguments':arguments,
            'expected':['tests.learning_os.'+module+'.'+cls.__name__+'.'+n for n in methods]})
    return result+old[-2:]


def certify(args):
    if args.enable_offline_surface or args.state_directory or args.report:
        raise ValueError('preparation_has_no_activation_or_state_override')
    args.ingestion=True;args.complete_session=True;args.mock_scenario='normal'
    baseline=verify_run(BASELINE)
    if DURABLE_ROOT.exists():raise ValueError('unexpected_real_accounting_store')
    before=fingerprints(args);stamp=snapshot_metadata(args)
    configuration=financial_configuration()
    packet={p.name:file_hash(p) for p in ROOT.iterdir() if p.is_file()}
    combined={**before,'financial_configuration':digest(configuration),'preparation_documents':digest(packet)}
    preserved=inputs();history=historical_set();history_hash=history.identity
    with tempfile.TemporaryDirectory(prefix='learning-os-7c-preparation-fingerprints-') as temp:
        fp_path=Path(temp)/'fingerprints.json';fp_path.write_text(json.dumps(before),encoding='utf-8')
        run=RunEvidence(RUNS,combined,specs(args,fp_path),scope='7C-preparation-focused-offline-only')
        print('IMMUTABLE PREPARATION RUN '+str(run.path),flush=True);records=[]
        try:
            for spec in run.specs:
                check_snapshot(args,before,stamp)
                if financial_configuration()!=configuration:raise RuntimeError('financial_configuration_changed')
                print('PREPARATION STAGE '+spec['name'],flush=True)
                records.append(run_stage(args,spec,run.path/'stages'))
            assert_unchanged(args,before)
            if (inputs()!=preserved or historical_set().identity!=history_hash or DURABLE_ROOT.exists()
                    or financial_configuration()!=configuration):raise RuntimeError('protected_inputs_changed')
            tests=[t for s in records for t in s['telemetry']['tests']]
            proof=[t['resource_owner_proof'] for t in tests
                if t.get('resource_owner_proof',{}).get('preparation_h1_actual_hermes_https') is True]
            if len(proof)!=1:raise RuntimeError('h1_specimen_missing')
            a,b=records[-2]['result'],records[-1]['result']
            if (a.get('browser_checks')!=53 or a.get('browser_failures')!=0
                    or a.get('renderer',{}).get('renderer_checks')!=6 or a['renderer'].get('failures')!=0
                    or b.get('gate_a_browser_checks')!=61 or b.get('failures')!=0
                    or b.get('replayed_surface_checks',{}).get('renderer',{}).get('renderer_checks')!=6
                    or b['replayed_surface_checks']['renderer'].get('failures')!=0):raise RuntimeError('browser_checks_incomplete')
            specimen=proof[0];bound=specimen['binding_specimen'];size=bound['wire_bytes']
            # Illustrative arithmetic only: rates in the observed dollar table,
            # conditional USD mapping, ZERO assumed tax. Not an approved estimate.
            illustrative=9*(size+1024)+15*1024
            proposal={'status':'unsigned_non_executable_rehearsal_not_call_authorization',
                'model':'kimi-k3','endpoint':'https://api.moonshot.ai/v1/chat/completions',
                'exercise_id':bound['exercise_id'],'source_version':bound['source_version'],
                'domain_id':bound['domain_id'],'domain_version':bound['domain_version'],
                'expected_instruction_id':'crystallography_v1@1/hint:H1',
                'request_body_sha256':bound['wire_sha256'],'request_body_bytes':size,
                'public_request_body_utf8':specimen['wire_utf8'],'fingerprints':before,
                'specimen_request_state':bound['request_state'],'synthetic_state_disposed_after_test':True,
                'future_call_requires_fresh_state_rebinding_and_human_confirmation':True,
                'pricing_draft_sha256':file_hash(ROOT/'price-policy-draft.json'),
                'risk_policy_sha256':json.loads((ROOT/'exception-proposal.json').read_text())['risk_policy_sha256'],
                'maximum_estimated_micro_usd':50000,'approved_estimate_micro_usd':None,
                'conditional_illustrative_pre_tax_micro_usd':illustrative,
                'illustrative_tax_fraction_headroom':str(50000/illustrative-1),
                'historical_conservative_carried_micro_usd':56991,
                'aggregate_with_maximum_new_estimate_micro_usd':106991,
                'real_ticket_created':False,'individual_call_approved':False,
                'H1_only_response_scope_certified_for_live':False,
                'blockers':['historical_unresolved','prospective_exception_unapproved','pricing_incomplete_and_unreviewed',
                    'individual_call_unapproved','real_transport_not_implemented_or_authorized',
                    'H1_only_operation_response_binding_requires_future_implementation']}
            report=run.finish(records,{'phase':'7C-preparation','python_tests':len(tests)+8,
                'browser_renderer_checks':126,'completed_stages':len(records),'failures':0,'errors':0,
                'skips':0,'timeouts':0,'cleanup_errors':0,'final_fingerprints':combined,
                'final_fingerprints_match':True,'model_input_isolation':'passed','learner_output_isolation':'passed',
                'protected_inputs':preserved,'protected_unchanged':True,'history_sha256':history_hash,
                'historical_classification':'indeterminate_dispatch_unresolved_not_reconciled',
                'baseline_report_sha256':file_hash(BASELINE/'report.json'),
                'baseline_counts':[baseline['python_tests'],baseline['browser_renderer_checks'],baseline['completed_stages']],
                'previous_full_inventory_reexecuted':False,'diagnostic_proposal':proposal,'preparation_documents':packet,
                'changed_file_manifest':{n:file_hash(PROJECT/n) for n in ('.gitattributes',
                    'tests/learning_os/prepare_7c.py','tests/learning_os/test_7c_preparation.py',
                    'tests/learning_os/preparation_runtime_checks.py',
                    *[p.relative_to(PROJECT).as_posix() for p in sorted(ROOT.iterdir()) if p.is_file()])},
                'real_kimi_calls':0,'real_profile_access':False,'new_real_grants':0,
                'durable_real_accounting_initialized':False,'phase7c_dispatch_implemented':False})
        except BaseException as error:
            if not (run.path/'complete.json').exists():run.write('failure.json',{'failure':trace_frames(error),'completed_stages':len(records)})
            raise
    print(json.dumps({k:report[k] for k in ('python_tests','browser_renderer_checks','completed_stages','real_kimi_calls')}),flush=True)
    return report


def main():
    cli=parser();cli.set_defaults(state_directory=None)
    cli.add_argument('--source-pdf',type=Path,required=True);cli.add_argument('--poppler',type=Path,required=True)
    certify(cli.parse_args());return 0


if __name__=='__main__':raise SystemExit(main())
