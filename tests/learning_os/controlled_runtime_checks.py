"""Actual pinned AIAgent/SDK/forwarder, synthetic approvals and local TLS only."""
import argparse
import copy
import json
import tempfile
import unittest
from pathlib import Path
from learning_os.harness.diagnostic_scope import DiagnosticScope,H1
from learning_os.surface.controlled_runtime import ControlledRuntime
from learning_os.surface.m7_control import exception_confirmation,call_confirmation
from learning_os.surface.m7_accounting import Milestone7Accounting
from learning_os.surface.m7_pricing import PricingPolicy,FinanceError
from learning_os.surface.projection import build_request
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.usage import ForwardingError
from tests.learning_os.m7_finance_fixture import NOW,policy_data,call_binding,synthetic_history,ponder

RUNTIME=None


class ControlledRuntimeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='learning-os-7b-controlled-runtime-');self.addCleanup(self.tmp.cleanup)
        self.home=Path(self.tmp.name);self.path=self.home/'learner.db'
        self.h=ponder(self.path);self.addCleanup(self.h.close)
        self.peer=KimiMock(self.home,smoke=True).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.history=synthetic_history(self.home/'history',unresolved=True)
        self.original=[p.read_bytes() for p in self.history.paths]
        self.policy=PricingPolicy(policy_data());self.fp=call_binding(self.policy)['fingerprints']
        self.store=Milestone7Accounting._create_test(self.home/'finance',self.history,lambda:NOW)
        self.runtime=ControlledRuntime(*RUNTIME,self.store,self.policy,lambda:self.fp,mock=self.peer.target,timeout_caps={'headers':3,'body':3})
        self.addCleanup(self.runtime.close)
        self.runtime.scope=DiagnosticScope.issue(self.h,'p','operation')
        self.request=self.runtime.project_request(build_request(self.h,'p'))
        self.proposal=self.runtime.prepare(self.h,'p','operation',self.request)
        self.peer.responses=[self.response]

    def response(self,body):
        response=self.peer.valid_response(body);message=response['choices'][0]['message'];message['content']=None
        message['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':H1,'diagnosis':'sem_execucao'})
        response['usage'].update(completion_tokens=291,total_tokens=891,completion_tokens_details={'reasoning_tokens':13})
        return 200,response

    def approve(self):
        c=self.runtime.call;p=c.exception_proposal('SYNTHETIC REVIEWER')
        c.approve_exception(p,exception_confirmation(p));c.approve(call_confirmation(c.review()))

    def test_h1_only_actual_loop_sdk_and_tls_with_historical_hold_carried(self):
        self.approve()
        try:accepted=self.runtime.execute_approved(self.path)
        except ForwardingError:
            self.fail(json.dumps(self.runtime.last_forwarder,sort_keys=True))
        self.assertTrue(accepted)
        self.assertEqual(len(self.peer.calls),1)
        call=self.peer.calls[0];self.assertEqual(call['wire'],self.runtime.call.wire)
        public=json.loads(call['body']['messages'][1]['content'])
        self.assertEqual(public['authorized_instruction_ids'],['hint:H1']);self.assertEqual(list(public['instruction_choices']),[H1])
        self.assertEqual(self.h.accepted_instruction('p','operation'),self.h.canonical('p','hint','H1'))
        self.assertEqual(self.h.state('p')['slots'],{})
        self.assertEqual(self.original,[p.read_bytes() for p in self.history.paths])
        self.assertEqual(self.runtime.store.records()[0]['status'],'unresolved')
        self.assertEqual(self.runtime.last_forwarder['http_status'],200)
        self.assertEqual(self.runtime.last_envelope['guard_events'],[])
        self.evidence={'controlled_actual_hermes_https':True,'h1_only':True,
            'sdk_body_bytes':len(call['wire']),'real_kimi_calls':0,'real_profile_access':False,
            'model_input_isolation':True,'learner_output_isolation':True,'historical_hold_unchanged':True}
        with self.assertRaises(FinanceError):self.runtime.execute_approved(self.path)

    def test_other_valid_hint_rejected_not_replaced_and_usage_retained(self):
        def h2(body):
            status,response=self.response(body)
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':H1.replace('H1','H2'),'diagnosis':'sem_execucao'})
            return status,response
        self.peer.responses=[h2];self.approve()
        with self.assertRaises(ForwardingError):self.runtime.execute_approved(self.path)
        self.assertIsNone(self.h.accepted_instruction('p','operation'))
        self.assertEqual(self.h.state('p')['hint_level'],'none');self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(self.runtime.last_forwarder['validation_failure'],'selection_not_authorized')
        self.assertIsNotNone(self.runtime.store.records()[0]['usage_json'])

    def test_no_approval_or_changed_fingerprint_never_starts_agent(self):
        with self.assertRaises(FinanceError):self.runtime.execute_approved(self.path)
        self.approve();self.fp={**self.fp,'application':'f'*64}
        with self.assertRaises(FinanceError):self.runtime.execute_approved(self.path)
        self.assertEqual(self.peer.calls,[]);self.assertEqual(self.runtime.calls,0)
        self.assertEqual(self.runtime.store.records(),[])

    def test_timeout_consumed_ticket_is_uncertain_after_restart_without_retry(self):
        self.peer.responses=['timeout'];self.approve()
        with self.assertRaises(ForwardingError):self.runtime.execute_approved(self.path)
        self.assertEqual(len(self.peer.calls),1);self.assertIsNone(self.h.accepted_instruction('p','operation'))
        before=self.runtime.store.records();self.runtime.store.close()
        new=Milestone7Accounting._open_test(self.home/'finance',self.history,lambda:NOW)
        self.runtime.store=self.runtime.call.store=new
        self.assertEqual(new.records(),before);self.assertEqual(new.status(self.proposal['ticket'])['status'],'uncertain')
        with self.assertRaises(FinanceError):self.runtime.execute_approved(self.path)

    def test_429_persists_cooldown_and_cannot_redispatch(self):
        self.peer.responses=[(429,{'error':{'message':'UNSAFE_RUNTIME_SOURCE_SENTINEL'}})];self.approve()
        with self.assertRaises(ForwardingError):self.runtime.execute_approved(self.path)
        self.assertEqual(len(self.peer.calls),1)
        self.assertGreater(self.runtime.store.db.execute("SELECT value FROM kimi_control WHERE name='cooldown'").fetchone()[0],NOW)
        with self.assertRaises(FinanceError):self.runtime.execute_approved(self.path)


def main():
    global RUNTIME
    cli=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages'):cli.add_argument('--'+name,required=True)
    cli.add_argument('--test',action='append');cli.add_argument('--report',type=Path)
    a=cli.parse_args();RUNTIME=(a.hermes_source,a.hermes_python,a.hermes_site_packages)
    suite=unittest.TestSuite(ControlledRuntimeTests(n) for n in a.test) if a.test else unittest.defaultTestLoader.loadTestsFromTestCase(ControlledRuntimeTests)
    r=unittest.TextTestRunner(verbosity=2).run(suite)
    if a.report:a.report.write_text(json.dumps({'tests':r.testsRun,'failures':len(r.failures),'errors':len(r.errors),'skips':len(r.skipped),'real_kimi_calls':0}),encoding='utf-8')
    return 0 if r.wasSuccessful() and not r.skipped else 1


if __name__=='__main__':raise SystemExit(main())
