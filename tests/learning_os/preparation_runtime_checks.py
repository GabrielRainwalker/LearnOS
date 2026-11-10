"""Three offline preparation probes using the actual AIAgent and HTTPS stack.

No executable proposal escapes TEMP. Only a public request specimen and immutable
binding facts are retained, never provider content, reasoning, headers or keys.
"""
import argparse
import hashlib
import json
from pathlib import Path
import unittest

from learning_os.surface.m7_authorization import prepare_proposal
from learning_os.surface.m7_risk import approved_policy,decision,confirmation,approve_offline,reserve_offline,consume_offline
from learning_os.surface.m7_pricing import FinanceError
from learning_os.surface.projection import build_request
from learning_os.surface.smoke_transport import SmokeRuntime
from learning_os.surface.usage import ForwardingError
from tests.learning_os import m7_runtime_checks as prior
from tests.learning_os.m7_finance_fixture import NOW

FINGERPRINTS=None
H1='crystallography_v1@1/hint:H1'


class PreparationRuntimeTests(unittest.TestCase):
    def setUp(self):
        prior.M7RuntimeTests.setUp(self)
        self.fp=dict(FINGERPRINTS)
        original=SmokeRuntime.forward.__get__(self.runtime,SmokeRuntime)
        def guarded(body,wire,session_id,request_id,generation=1):
            # All grants/reservations in this probe are synthetic TEMP records.
            p=prepare_proposal(self.financial,self.h,session_id,request_id,body,wire,H1,self.policy,self.fp)
            risk=approved_policy()
            exception={'version':'synthetic-preparation-v1',
                'kind':'one_prospective_diagnostic_not_legacy_fourth_smoke',
                'history_sha256':self.history.identity,'proposal_sha256':p['binding_hash'],
                'risk_policy_sha256':risk['sha256'],'expires_at':NOW+250,
                'reviewer':'SYNTHETIC OWNER','historical_records_unchanged':True,'unresolved_override':False}
            d=decision(self.financial,p['ticket'],risk,exception,self.policy,wire)
            approve_offline(self.financial,p['ticket'],risk,exception,self.policy,wire,confirmation(d))
            reserve_offline(self.financial,p['ticket'],self.policy,wire)
            consume_offline(self.financial,p['ticket'],self.policy,wire)
            self.bound=json.loads(p['binding'])
            try:
                value=original(body,wire,session_id,request_id,generation)
                numeric=json.loads(self.runtime.ledger.records()[0]['usage_json'])
                usage={'prompt_tokens':numeric['input_tokens'],'completion_tokens':numeric['output_tokens'],
                    'prompt_tokens_details':{'cached_tokens':numeric['cached_tokens'],
                        'cache_write_tokens':numeric['cache_write_tokens']}}
                if numeric['reasoning_tokens'] is not None:
                    usage['completion_tokens_details']={'reasoning_tokens':numeric['reasoning_tokens']}
                self.financial.report_usage(p['ticket'],usage,self.policy)
                return value
            except ForwardingError as error:
                self.financial.uncertain(p['ticket'],'provider_timeout' if error.code=='provider_timeout' else 'provider_unavailable')
                raise
        self.runtime.forward=guarded

    # Used by the inherited fixture's original closure only, replaced above.
    authorize_financial=prior.M7RuntimeTests.authorize_financial
    run_action=prior.M7RuntimeTests.run_action

    def test_ponder_h1_v4_actual_sdk_specimen_has_complete_public_binding(self):
        def h1(body):
            response=self.peer.valid_response(body)
            message=response['choices'][0]['message']
            message['content']=None
            message['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':H1,'diagnosis':'sem_execucao'})
            # A callable response bypasses KimiMock's default smoke usage
            # adjustment. Supply the existing short synthetic tool-call usage;
            # do not increase the certified completion limit for this probe.
            response['usage'].update(completion_tokens=291,total_tokens=891,
                completion_tokens_details={'reasoning_tokens':13})
            return 200,response
        self.peer.responses=[h1]
        self.assertEqual(self.h._store.db.execute('SELECT version FROM metadata').fetchone()[0],4)
        self.assertIn('hint:H1',self.h.complete_choices('p'))
        self.assertTrue(self.run_action())
        self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.h.accepted_instruction('p','hint'),self.h.canonical('p','hint','H1'))
        self.assertEqual(self.h.state('p')['slots'],{})
        self.assertEqual(self.financial.records()[0]['status'],'unresolved')
        wire=self.peer.calls[0]['wire'];body=self.peer.calls[0]['body']
        self.assertEqual(hashlib.sha256(wire).hexdigest(),self.bound['wire_sha256'])
        self.assertLessEqual(len(wire),2560)
        self.assertEqual(body['reasoning_effort'],'low');self.assertEqual(body['max_completion_tokens'],1024)
        self.assertIs(body['stream'],False)
        for sentinel in ('SOURCE_SENTINEL','GOLD_SENTINEL','SYNTHETIC OWNER','risk_acceptance','authorization','tolerance'):
            self.assertNotIn(sentinel,wire.decode('utf-8'))
        self.assertEqual(self.bound['fingerprints'],FINGERPRINTS)
        # Only this public-input specimen is persisted; no response content.
        self.evidence={'preparation_h1_actual_hermes_https':True,'wire_utf8':wire.decode('utf-8'),
            'binding_specimen':self.bound,'source_closure':'synthetic_verified_fixture',
            'synthetic_reservation_only':True,'model_input_isolation':'passed',
            'learner_output_isolation':'passed','real_kimi_calls':0,
            'scope_limitation':'existing_request_also_allows_other_hints_future_H1_only_response_scope_must_be_enforced'}

    def test_request_state_or_body_mutation_fails_before_upstream(self):
        bad=json.loads(json.dumps(self.plan))
        public=json.loads(bad['messages'][1]['content']);public['request_state']='f'*64
        bad['messages'][1]['content']=json.dumps(public)
        self.runtime.arm(bad,prior.CONFIRMATION)
        with self.assertRaises(ValueError):self.runtime.run(self.path,'p','mutated',bad)
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.financial.records(),[])

    def test_general_approval_or_draft_exception_never_arms_real_path(self):
        for evidence in (None,{'risk_accepted':True},{'individual_approval':True,'exception':'draft'}):
            with self.assertRaises(FinanceError):self.financial.authorize_real('no-real-ticket',evidence)
            with self.assertRaises(FinanceError):self.financial.dispatch_real('no-real-ticket',evidence)
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.runtime.calls,0)
        self.assertFalse(self.runtime.armed);self.assertEqual(self.financial.records(),[])

    def test_current_harness_permitted_set_is_broader_than_future_H1_call_scope(self):
        from learning_os.surface.instruction_selection import validate_mapping,resolve
        mapping=validate_mapping(self.plan)
        self.assertIn(H1,mapping)
        self.assertIn('crystallography_v1@1/hint:H2',mapping)
        # This is an explicit readiness limitation, not an H1-only guarantee.
        # A future implementation must compare the selected ID to the approved
        # operation before releasing the action. No runtime change is made here.
        self.assertEqual(resolve({'instruction_id':'crystallography_v1@1/hint:H2',
            'diagnosis':'sem_execucao'},self.plan).hint_level,'H2')
        self.assertEqual(self.peer.calls,[])


def main():
    global FINGERPRINTS
    cli=argparse.ArgumentParser()
    for n in ('hermes-source','hermes-python','hermes-site-packages','fingerprints'):cli.add_argument('--'+n,required=True)
    cli.add_argument('--test',action='append');cli.add_argument('--report',type=Path)
    args=cli.parse_args();prior.RUNTIME=(args.hermes_source,args.hermes_python,args.hermes_site_packages)
    FINGERPRINTS=json.loads(Path(args.fingerprints).read_text())
    suite=unittest.TestSuite(PreparationRuntimeTests(n) for n in args.test) if args.test else unittest.defaultTestLoader.loadTestsFromTestCase(PreparationRuntimeTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    if args.report:args.report.write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),
        'errors':len(result.errors),'skips':len(result.skipped),'real_kimi_calls':0}),encoding='utf-8')
    return 0 if result.wasSuccessful() and not result.skipped else 1


if __name__=='__main__':raise SystemExit(main())
