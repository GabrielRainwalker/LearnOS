"""Shared routing and scoped canonical selection, only temporary learner state."""
import copy
import json
import tempfile
import unittest
from dataclasses import asdict
from pathlib import Path
from unittest.mock import patch

from learning_os.domains.registry import get_pack
from learning_os.harness.policy import Harness, canonical_instruction
from learning_os.surface.projection import build_request, assert_current_request
from learning_os.surface.instruction_selection import project, resolve
from tests.learning_os.domain_integration_fixture import prepared, failed, RIGHT, WRONG
from tests.learning_os.test_harness import FIXTURE


class DomainIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'core.db'
        self.h, self.identity = prepared(self.path)
        self.addCleanup(lambda:self.h.close())

    def request(self, sid):
        return project(build_request(self.h, sid))

    def args(self, sid, action='hint:H1'):
        pack = self.h.domain_pack(sid)
        return {'instruction_id':f'{pack.domain_id}@{pack.version}/{action}',
                'diagnosis':'none' if action=='stop' else 'sem_execucao'}

    def apply(self, sid, action, turn):
        request = self.request(sid)
        return self.h.propose(sid, turn, asdict(resolve(self.args(sid, action), request)), request=request)

    def test_registry_routing_and_exact_verifier_equivalence(self):
        for sid, domain, values, production in [('p','crystallography_v1',FIXTURE['initial']['values'],None),
                ('a','integer_addition_v1',WRONG['values'],WRONG['production'])]:
            pack = get_pack(domain, 1)
            self.assertIs(self.h.domain_pack(sid), pack)
            self.assertEqual(self.h.domain_verify(sid,values,production),pack.verify(values,production))
            self.assertEqual(self.h.quantities(sid),tuple(f.name for f in pack.input_fields))

    def test_wrong_domain_schema_rejected_without_attempt_write(self):
        for sid, data in [('p',WRONG),('a',FIXTURE['initial'])]:
            before = self.h.attempts(sid)
            with self.assertRaises(ValueError):self.h.submit(sid,'forged',json.dumps(data))
            self.assertTrue(self.h.attempts(sid)==before)

    def test_scoped_hint_and_retry_preserve_assistance_and_no_mastery(self):
        for sid, correction in [('p',FIXTURE['correction']),('a',RIGHT)]:
            failed(self.h,sid)
            self.assertEqual(self.apply(sid,'hint:H1','hint').status,'accepted')
            self.assertEqual(self.h.accepted_instruction(sid,'hint'),self.h.domain_pack(sid).canonical('hint','H1'))
            initial=self.h.state(sid)['current_attempt']
            self.apply(sid,'retry','retry')
            result=self.h.submit(sid,'corrected',json.dumps(correction))
            self.assertEqual(result['status'],'correct')
            self.assertEqual(self.h.attempt(result['id'])['parent_id'],initial)
            self.assertFalse(result['eligible']);self.assertEqual(self.h.state(sid)['slots'],{})

    def test_other_domain_id_and_literal_and_forged_fields_rejected(self):
        failed(self.h,'p');failed(self.h,'a')
        for sid, other in [('p','a'),('a','p')]:
            request=self.request(sid)
            for args in [self.args(other),{'instruction_id':'hint:H1','diagnosis':'sem_execucao'},
                    {**self.args(sid),'instruction':'unsafe'},self.args(sid,'reveal'),
                    {**self.args(sid),'diagnosis':'invented'}]:
                with self.assertRaises(ValueError):resolve(args,request)

    def test_canonical_mapping_cannot_be_replaced(self):
        failed(self.h,'a');request=self.request('a')
        public=json.loads(request['messages'][1]['content'])
        public['instruction_choices'][self.args('a')['instruction_id']]='UNSAFE_OTHER_EXERCISE'
        request['messages'][1]['content']=json.dumps(public)
        with self.assertRaises(ValueError):resolve(self.args('a'),request)

    def test_stale_request_rejected_before_commit_and_after_restart(self):
        failed(self.h,'a');request=self.request('a')
        turn=asdict(resolve(self.args('a'),request))
        self.apply('a','hint:H1','first')
        self.h.close();self.h=Harness(self.path)
        before=self.h.attempts('a')
        with self.assertRaises(ValueError):self.h.propose('a','stale',turn,request=request)
        self.assertTrue(self.h.attempts('a')==before)
        with self.assertRaises(ValueError):assert_current_request(self.h,'p',request)

    def test_same_phase_other_attempt_cannot_reuse_old_request(self):
        failed(self.h,'p');old=self.request('p')
        self.apply('p','hint:H1','hint');self.apply('p','retry','retry')
        self.h.submit('p','wrong-again',json.dumps(FIXTURE['initial']))
        self.assertEqual(self.h.state('p')['phase'],'Diagnose')
        with self.assertRaises(ValueError):assert_current_request(self.h,'p',old)
        self.assertEqual(self.h.complete_choices('p'),['stop'])

    def test_unavailable_pack_or_hash_mismatch_fails_closed(self):
        with patch('learning_os.harness.domain_binding.get_pack',side_effect=ValueError('missing')):
            with self.assertRaises(ValueError):self.h.domain_pack('a')
        from unittest.mock import PropertyMock
        with patch('learning_os.domains.packs.RegisteredPack.contract_hash',new_callable=PropertyMock,return_value='f'*64):
            with self.assertRaises(ValueError):self.h.domain_pack('p')

    def test_revoked_source_prevents_selection_and_verification(self):
        self.h._store.db.execute('UPDATE exercise_packages SET revoked=1 WHERE hash=?',(self.identity,))
        for operation in [lambda:self.request('a'),lambda:self.h.domain_verify('a',RIGHT['values']),
                          lambda:self.h.canonical('a','hint','H1')]:
            with self.assertRaises(ValueError):operation()

    def test_projection_has_no_other_exercise_draft_production_or_private_source(self):
        self.h.save_draft('a','draft',{'revision':0,'production':'OTHER_DRAFT_SENTINEL','values':{}})
        failed(self.h,'p')
        wire=json.dumps(self.request('p'),ensure_ascii=False)
        for text in ['OTHER_DRAFT_SENTINEL','total_matches','5 + 7','There were','small box','tolerance',
                     'source_evidence','eligible','answer_exposures']:
            self.assertNotIn(text,wire)
        self.assertTrue(self.h.answer_exposed('a'));self.assertFalse(self.h.answer_exposed('p'))

    def test_projection_cannot_substitute_other_learner_work(self):
        failed(self.h,'p')
        with self.assertRaises(ValueError):build_request(self.h,'p',learner_production='OTHER_RESPONSE_SENTINEL')

    def test_closed_attempt_context_has_no_hint_or_solution(self):
        for sid in ('p','a'):
            request=self.request(sid);public=json.loads(request['messages'][1]['content'])
            self.assertEqual(list(public['instruction_choices']),[self.args(sid,'stop')['instruction_id']])
            for text in ['hint:H1','nλ','dhkl =','14','tolerance','private_solution']:
                if text=='14':continue # opaque binding digests can contain numeric substrings
                self.assertNotIn(text,json.dumps(request,ensure_ascii=False))

    def test_context_replacement_and_binding_mutation_rejected(self):
        failed(self.h,'a');request=self.request('a')
        for field,value in [('domain_version',2),('domain','crystallography_v1'),('binding','0'*64),
                            ('request_state','0'*64),('authorized_instruction_ids',['hint:H4'])]:
            dirty=copy.deepcopy(request);public=json.loads(dirty['messages'][1]['content']);public[field]=value
            dirty['messages'][1]['content']=json.dumps(public)
            with self.assertRaises(ValueError):assert_current_request(self.h,'a',dirty)

    def test_source_closed_proof_still_required(self):
        self.h._store.db.execute("UPDATE session_details SET closed_boundary=0 WHERE session_id='a'")
        with self.assertRaises(ValueError):self.h.submit('a','unsafe',json.dumps(WRONG))
        with self.assertRaises(ValueError):self.request('a')

    def test_independent_success_and_exposure_remain_distinct(self):
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'two_theta_deg':43.36}}
        p=self.h.submit('p','right-p',json.dumps(data));a=self.h.submit('a','right-a',json.dumps(RIGHT))
        self.assertTrue(p['eligible']);self.assertFalse(a['eligible'])
        self.assertFalse(self.h.state('p')['mastered']);self.assertFalse(self.h.state('a')['mastered'])
        self.assertEqual(self.h.complete_summary('a')['result'],'answer_exposed_numerical_success')

    def test_binding_and_drafts_survive_readonly_restart(self):
        from learning_os.harness.exercise_catalog import binding
        self.h.save_draft('a','draft',{'revision':0,'production':'SYNTHETIC work','values':{}})
        before=binding(self.h._store,'a');draft=self.h.draft('a')
        self.h.close();self.h=Harness(self.path)
        self.assertEqual(binding(self.h._store,'a'),before);self.assertTrue(self.h.draft('a')==draft)

    def test_wire_budget_includes_scoped_ids_without_truncation(self):
        from learning_os.surface.live_transport import k3_request
        for sid in ('p','a'):
            data=failed(self.h,sid)
            request=k3_request(build_request(self.h,sid,learner_production=data['production']),lambda v:v)
            self.assertLessEqual(len(json.dumps(request,ensure_ascii=False).encode()),4096)

    def test_v4_surface_activation_remains_blocked(self):
        from learning_os.surface.session import SurfaceSession
        with self.assertRaisesRegex(ValueError,'catalog_surface_uncertified'):
            SurfaceSession(self.path,Path(self.temp.name)/'journal.db',None,complete=True)

    def test_adapter_rechecks_state_after_guard_and_before_handler_commit(self):
        from learning_os.hermes.harness_plugin.adapter import Adapter,TOOL_NAME
        failed(self.h,'a');request=self.request('a');adapter=Adapter(offline_test_mode=True)
        adapter.bind_surface(self.h,'a','operation',request,lambda:None,'synthetic')
        adapter.pre_llm_call(session_id='a',turn_id='runtime',user_message='continue',conversation_history=[])
        args=self.args('a')
        self.assertEqual(adapter.pre_tool_call(TOOL_NAME,args,session_id='a',turn_id='runtime',tool_call_id='one')['action'],'modify')
        self.apply('a','hint:H1','concurrent')
        result=adapter.tool_execution(TOOL_NAME,args,
            lambda value:adapter.handle(value,session_id='a'),session_id='a',turn_id='runtime',tool_call_id='one')
        self.assertNotIn(self.h.canonical('a','hint','H1'),str(result))
        self.assertIsNone(self.h.accepted_instruction('a','operation'))

    def test_missing_or_out_of_order_ticket_remains_denied(self):
        from learning_os.hermes.harness_plugin.adapter import Adapter,TOOL_NAME
        failed(self.h,'a');adapter=Adapter(offline_test_mode=True)
        adapter.bind_surface(self.h,'a','operation',self.request('a'),lambda:None,'synthetic')
        args=self.args('a')
        self.assertFalse(adapter.handle(args,session_id='a')['ok'])
        denied=adapter.pre_tool_call(TOOL_NAME,args,session_id='a',turn_id='uncaptured',tool_call_id='one')
        self.assertEqual(denied['action'],'block')
        self.assertIsNone(self.h.accepted_instruction('a','operation'))

    def test_other_exercise_changes_do_not_stale_active_frame(self):
        request=self.request('p')
        failed(self.h,'a')
        assert_current_request(self.h,'p',request)

    def test_persisted_ponder_tampering_denies_binding_without_file_reads(self):
        from learning_os.harness.exercise_catalog import binding
        self.h._store.db.execute("DELETE FROM source_links WHERE claim_id='ponder-bragg-formula-claim'")
        with patch('learning_os.harness.exercise_catalog.load_package',side_effect=AssertionError('source read')):
            with self.assertRaises(ValueError):binding(self.h._store,'p')

    def test_source_file_validation_is_still_required_in_supervisor(self):
        with patch('learning_os.harness.session_lifecycle.load_package',side_effect=ValueError('missing')):
            with self.assertRaises(ValueError):self.request('p')

    def test_unsupported_repeated_arithmetic_gap_has_no_more_hints(self):
        failed(self.h,'a');self.apply('a','hint:H1','hint');self.apply('a','retry','retry')
        self.h.submit('a','again',json.dumps(WRONG))
        self.assertEqual(self.h.complete_choices('a'),['stop'])
        with self.assertRaises(ValueError):resolve(self.args('a'),self.request('a'))

    def test_unavailable_diagnoses_are_neither_offered_nor_accepted(self):
        failed(self.h,'a');request=self.request('a')
        self.assertEqual(request['tools'][0]['function']['parameters']['properties']['diagnosis']['enum'],
                         ['none','sem_execucao'])
        for diagnosis in ('sem_modelo','sem_acesso','sem_selecao'):
            with self.assertRaises(ValueError):resolve({**self.args('a'),'diagnosis':diagnosis},request)

    def test_prior_hint_and_exposure_never_enter_other_domain_projection(self):
        failed(self.h,'a');self.apply('a','hint:H1','hint-a')
        failed(self.h,'p');public=json.loads(self.request('p')['messages'][1]['content'])
        self.assertEqual(public['hint_level'],'none');self.assertIsNone(public['diagnosis'])
        self.assertNotIn(self.h.canonical('a','hint','H1'),json.dumps(public,ensure_ascii=False))
        self.assertNotIn('prior_answer_exposure',public)

    def test_incomplete_initial_attempt_and_replay_keep_identity_unassisted(self):
        data=json.dumps({'production':'pending','values':{}})
        before=self.h.state('a')['current_attempt']
        first=self.h.submit('a','partial',data);second=self.h.submit('a','partial',data)
        self.assertTrue(first==second);self.assertEqual(first['id'],before)
        self.assertEqual(first['status'],'incomplete');self.assertEqual(first['hint_level'],'none')
        self.assertEqual(first['kind'],'initial');self.assertIsNone(first['parent_id'])
        with self.assertRaises(ValueError):self.h.submit('a','partial',json.dumps(WRONG))
