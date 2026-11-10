"""Provider compatibility checks independent of network and real credentials."""
import json
import tempfile
import unittest
from pathlib import Path
from learning_os.harness.policy import Harness
from learning_os.harness.contracts import ponder_target
from learning_os.surface.projection import build_request
from learning_os.surface.instruction_selection import project
from learning_os.surface.response_validation import validate_tool_reply
from learning_os.surface.usage import cost_usage,ForwardingError
from learning_os.surface.offline_provider import KimiMock


class ProviderContractUnitTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.h=Harness(Path(self.temp.name)/'core.db');self.addCleanup(self.h.close)
        self.h.begin(ponder_target(),'s')
        from tests.learning_os.test_harness import FIXTURE
        self.h.submit('s','first',json.dumps(FIXTURE['initial']))
        self.request=project(build_request(self.h,'s'))
        self.response=KimiMock.valid_response(self.request)

    def validate(self):
        diagnostic={}
        turn=validate_tool_reply(self.response,diagnostic,smoke=True,output_limit=1024,output_tokens=900,request=self.request)
        return turn,diagnostic

    def test_refusal_cannot_coexist_with_an_accepted_tool(self):
        self.response['choices'][0]['message']['refusal']='PRIVATE_REFUSAL'
        turn,diagnostic=self.validate()
        self.assertIsNone(turn);self.assertEqual(diagnostic['validation_failure'],'refusal')
        self.assertNotIn('PRIVATE_REFUSAL',json.dumps(diagnostic))

    def test_null_refusal_is_compatible(self):
        self.response['choices'][0]['message']['refusal']=None
        turn,diagnostic=self.validate();self.assertIsNotNone(turn)
        self.assertEqual(diagnostic['validation_failure'],'none')

    def test_cache_partition_and_optional_reasoning_count(self):
        record=cost_usage({'prompt_tokens':600,'completion_tokens':900,'total_tokens':1500,
            'prompt_tokens_details':{'cached_tokens':100,'cache_write_tokens':200}})
        self.assertIsNone(record['reasoning_tokens'])
        self.assertEqual((record['cached_tokens'],record['cache_write_tokens']),(100,200))

    def test_overlapping_cache_and_invalid_reasoning_counts_fail_closed(self):
        for usage in ({'prompt_tokens_details':{'cached_tokens':500,'cache_write_tokens':200}},
                {'completion_tokens_details':{'reasoning_tokens':901}}):
            with self.assertRaises(ForwardingError):cost_usage({'prompt_tokens':600,'completion_tokens':900,**usage})

    def test_mock_authority_requires_explicit_mock_target(self):
        from learning_os.surface.smoke_transport import SmokeRuntime,_OfflineSmokePermit
        with self.assertRaises(ForwardingError):SmokeRuntime(None,None,None,None,_OfflineSmokePermit())

    def qualified_request(self):
        from learning_os.surface.instruction_selection import choices,canonical,schema
        public=json.loads(self.request['messages'][1]['content'])
        public.update(binding='synthetic-binding',domain='crystallography_v1',domain_version=1,
            authorized_instruction_ids=['stop','hint:H2'])
        public['instruction_choices']={i:canonical(public,*pair) for i,pair in choices(public).items()}
        self.request['messages'][1]['content']=json.dumps(public)
        self.request['tools'][0]['function']['parameters']=schema(public)

    def test_sanitized_dto_preserves_already_authorized_qualified_id(self):
        from learning_os.surface.instruction_selection import resolve,selection
        self.qualified_request()
        args={'instruction_id':'crystallography_v1@1/hint:H2','diagnosis':'sem_execucao'}
        turn=resolve(args,self.request)
        self.assertEqual(selection(turn,request=self.request),args)

    def test_sanitized_dto_cannot_repair_arbitrary_instruction_text(self):
        from dataclasses import replace
        from learning_os.surface.instruction_selection import resolve,selection,SelectionError
        self.qualified_request()
        turn=resolve({'instruction_id':'crystallography_v1@1/hint:H2','diagnosis':'sem_execucao'},self.request)
        with self.assertRaises(SelectionError):selection(replace(turn,instruction='UNSAFE'),request=self.request)


if __name__=='__main__':unittest.main()
