import copy
import json
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path

from tests.learning_os.m7_finance_fixture import ponder
from learning_os.harness.diagnostic_scope import DiagnosticScope, H1
from learning_os.surface.projection import build_request
from learning_os.surface.live_transport import k3_request
from learning_os.surface.instruction_selection import resolve


class DiagnosticScopeTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='learning-os-7b-scope-')
        self.addCleanup(self.tmp.cleanup)
        self.h=ponder(Path(self.tmp.name)/'state.db'); self.addCleanup(self.h.close)
        self.scope=DiagnosticScope.issue(self.h,'p','operation')
        self.request=k3_request(self.scope.project(build_request(self.h,'p')),lambda t:t)
        self.request['max_completion_tokens']=1024

    def test_only_h1_is_offered_and_harness_accepts_exact_selection(self):
        p=json.loads(self.request['messages'][1]['content'])
        self.assertEqual(p['authorized_instruction_ids'],['hint:H1'])
        self.assertEqual(list(p['instruction_choices']),[H1])
        turn=resolve({'instruction_id':H1,'diagnosis':'sem_execucao'},self.request)
        self.assertEqual(self.h.propose('p','operation',asdict(turn),request=self.request,scope=self.scope).status,'accepted')
        self.assertEqual(self.h.state('p')['hint_level'],'H1')

    def test_narrowed_wire_without_trusted_scope_is_rejected(self):
        turn=resolve({'instruction_id':H1,'diagnosis':'sem_execucao'},self.request)
        with self.assertRaises(ValueError):
            self.h.propose('p','operation',asdict(turn),request=self.request)

    def test_otherwise_valid_h2_cannot_cross_transaction_scope(self):
        broad=k3_request(build_request(self.h,'p'),lambda t:t)
        turn=resolve({'instruction_id':H1.replace('H1','H2'),'diagnosis':'sem_execucao'},broad)
        with self.assertRaises(ValueError):
            self.h.propose('p','operation',asdict(turn),request=self.request,scope=self.scope)
        self.assertEqual(self.h.state('p')['hint_level'],'none')
        self.assertIsNone(self.h.accepted_instruction('p','operation'))

    def test_identity_diagnosis_extra_arguments_and_stale_scope_rejected(self):
        turn=asdict(resolve({'instruction_id':H1,'diagnosis':'sem_execucao'},self.request))
        for sid,op,payload in [('p','other',turn),('p','operation',{**turn,'diagnosis':'conceitual'}),
                               ('p','operation',{**turn,'mastered':True})]:
            with self.assertRaises(ValueError):
                self.h.propose(sid,op,payload,request=self.request,scope=self.scope)
        self.h.propose('p','operation',turn,request=self.request,scope=self.scope)
        with self.assertRaises(ValueError):
            self.h.propose('p','operation',turn,request=self.request,scope=self.scope)

    def test_model_cannot_expand_scope_or_forge_domain(self):
        for field,value in [('domain','integer_addition_v1'),('authorized_instruction_ids',['hint:H1','hint:H2'])]:
            bad=copy.deepcopy(self.request); public=json.loads(bad['messages'][1]['content'])
            public[field]=value;bad['messages'][1]['content']=json.dumps(public)
            with self.assertRaises(ValueError):self.scope.check(self.h,'p','operation',bad)

    def test_scope_only_issued_for_current_eligible_ponder_gap(self):
        data=self.scope.data()
        self.assertEqual(DiagnosticScope.restore(data),self.scope)
        for key in ('session_id','request_state','instruction_id'):
            bad={**data,key:'forged'}
            with self.assertRaises(ValueError):DiagnosticScope.restore(bad).check(self.h,'p','operation',self.request)
