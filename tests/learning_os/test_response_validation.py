"""Synthetic schema cases; never historic provider content or real credentials."""
import copy
import json
import unittest

from learning_os.surface.response_validation import validate_tool_reply
from learning_os.surface.smoke_diagnostics import safe_forwarder_diagnostics
from tests.learning_os.test_harness import proposal

PRIVATE = 'SYNTHETIC_PRIVATE_RESPONSE_SENTINEL'


def reply():
    return {'id': PRIVATE, 'object': 'chat.completion', 'created': 0, 'model': 'kimi-k3',
            'choices': [{'index': 0, 'finish_reason': 'tool_calls', 'message': {
                'role': 'assistant', 'content': PRIVATE, 'reasoning_content': PRIVATE,
                'tool_calls': [{'id': PRIVATE, 'type': 'function', 'function': {
                    'name': 'learning_os_tutor_turn', 'arguments': json.dumps(proposal())}}]}}]}


def scenario(name, *, selection=False):
    value = reply()
    choice = value['choices'][0]
    message = choice['message']
    call = message['tool_calls'][0]
    function = call['function']
    if selection:
        function['arguments'] = json.dumps({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'})
    expected = None
    if name == 'valid':
        pass
    elif name == 'optional_missing':
        for key in ('id', 'object', 'created'):
            value.pop(key)
        message.pop('content')
        message.pop('reasoning_content')
    elif name == 'optional_null':
        for key in ('id', 'object', 'created'):
            value[key] = None
        message['content'] = message['reasoning_content'] = None
    elif name == 'documented_extensions':
        value['system_fingerprint'] = PRIVATE
        choice['logprobs'] = None
        message['refusal'] = None
        call['index'] = 0
    elif name == 'prose_only':
        message.pop('tool_calls')
        choice['finish_reason'] = 'stop'
        expected = 'finish_reason'
    elif name == 'json_in_prose':
        message['content'] = function['arguments']
        message.pop('tool_calls')
        expected = 'tool_calls_missing'
    elif name == 'stop_with_tool':
        choice['finish_reason'] = 'stop'
        expected = 'finish_reason'
    elif name == 'truncated':
        choice['finish_reason'] = 'length'
        expected = 'output_limit'
    elif name == 'bad_arguments_json':
        function['arguments'] = '{'
        expected = 'arguments_json'
    elif name == 'duplicate_argument_key':
        function['arguments'] = '{"phase":"Diagnose","phase":"Intervene"}'
        expected = 'arguments_json'
    elif name == 'bad_arguments_schema':
        function['arguments'] = '{}'
        expected = 'arguments_schema'
    elif name == 'object_arguments':
        function['arguments'] = proposal()
        expected = 'arguments_json'
    elif name == 'wrong_tool':
        function['name'] = PRIVATE
        expected = 'tool_name'
    elif name == 'multiple_tools':
        message['tool_calls'].append(copy.deepcopy(call))
        expected = 'tool_call_count'
    elif name == 'additional_unauthorized_tool':
        message['tool_calls'].append({'id': PRIVATE, 'type': 'function', 'function': {'name': PRIVATE}})
        expected = 'tool_call_count'
    elif name == 'null_tools':
        message['tool_calls'] = None
        expected = 'tool_calls_type'
    elif name == 'empty_tools':
        message['tool_calls'] = []
        expected = 'tool_call_count'
    elif name == 'missing_finish':
        choice.pop('finish_reason')
        expected = 'finish_reason'
    elif name == 'null_finish':
        choice['finish_reason'] = None
        expected = 'finish_reason'
    elif name == 'private_finish':
        choice['finish_reason'] = PRIVATE
        expected = 'finish_reason'
    elif name == 'noncanonical_instruction':
        args = proposal()
        args['instruction'] = PRIVATE
        function['arguments'] = json.dumps(args)
        expected = 'arguments_schema' if selection else 'instruction_canonical'
    elif name == 'forged_mastery':
        args = proposal()
        args['mastered'] = True
        function['arguments'] = json.dumps(args)
        expected = 'arguments_schema'
    elif name == 'wrong_model':
        value['model'] = PRIVATE
        expected = 'model'
    elif name == 'nonobject_choice':
        value['choices'] = [None]
        expected = 'choice'
    elif name == 'nonobject_message':
        choice['message'] = None
        expected = 'message'
    elif name == 'nonobject_call':
        message['tool_calls'] = [None]
        expected = 'tool_call'
    elif name == 'nonobject_function':
        call['function'] = None
        expected = 'tool_function'
    elif name == 'missing_tool_id':
        call.pop('id')
        expected = 'tool_id'
    elif name == 'wrong_tool_type':
        call['type'] = PRIVATE
        expected = 'tool_type'
    elif name == 'wrong_role':
        message['role'] = PRIVATE
        expected = 'role'
    else:
        raise AssertionError('unknown synthetic scenario')
    return value, expected


SCENARIOS = ('valid', 'optional_missing', 'optional_null', 'documented_extensions', 'prose_only',
             'json_in_prose', 'stop_with_tool', 'truncated', 'bad_arguments_json', 'duplicate_argument_key',
             'bad_arguments_schema', 'object_arguments', 'wrong_tool', 'multiple_tools',
             'additional_unauthorized_tool', 'null_tools', 'empty_tools', 'missing_finish', 'null_finish',
             'private_finish', 'noncanonical_instruction', 'forged_mastery', 'wrong_model', 'nonobject_choice',
             'nonobject_message', 'nonobject_call', 'nonobject_function', 'missing_tool_id', 'wrong_tool_type', 'wrong_role')


class ResponseValidationTests(unittest.TestCase):
    def check_case(self, name):
        value, expected = scenario(name)
        result = {}
        turn = validate_tool_reply(value, result, smoke=True, output_limit=1024, output_tokens=291)
        self.assertEqual(turn is None, expected is not None)
        self.assertEqual(result['validation_failure'], expected or 'none')
        self.assertNotIn(PRIVATE, json.dumps(safe_forwarder_diagnostics(result)))
        if expected is None:
            self.assertEqual(turn.instruction, proposal()['instruction'])
            self.assertTrue(result['expected_tool_name_matched'])
            self.assertTrue(result['arguments_valid'])

    def test_diagnostic_filter_rejects_forged_unbounded_metadata(self):
        unsafe = {'finish_reason': PRIVATE, 'validation_failure': PRIVATE, 'tool_call_count': 10000,
                  'arguments_valid': PRIVATE, 'expected_tool_name_matched': 1,
                  'tool_calls_present': PRIVATE, 'arguments': PRIVATE, 'reasoning_content': PRIVATE}
        self.assertEqual(safe_forwarder_diagnostics(unsafe), {})

    def test_diagnostic_filter_preserves_only_exact_types_and_enums(self):
        safe = {'finish_reason': 'tool_calls', 'validation_failure': 'arguments_schema',
                'tool_call_count': 1, 'tool_calls_present': True, 'expected_tool_name_matched': True,
                'arguments_valid': False}
        self.assertEqual(safe_forwarder_diagnostics({**safe, 'content': PRIVATE}), safe)
        self.assertEqual(safe_forwarder_diagnostics({'tool_call_count': True}), {})

    def test_tool_count_diagnostic_is_saturated(self):
        value = reply()
        value['choices'][0]['message']['tool_calls'] *= 100
        result = {}
        self.assertIsNone(validate_tool_reply(value, result, smoke=True, output_limit=1024, output_tokens=291))
        self.assertEqual(result['tool_call_count'], 9)

    def test_output_limit_and_unknown_finish_remain_withheld(self):
        result = {}
        self.assertIsNone(validate_tool_reply(reply(), result, smoke=True, output_limit=1024, output_tokens=1025))
        self.assertEqual(result['validation_failure'], 'output_limit')
        value = reply()
        value['choices'][0]['finish_reason'] = {'private': PRIVATE}
        result = {}
        self.assertIsNone(validate_tool_reply(value, result, smoke=True, output_limit=1024, output_tokens=291))
        self.assertEqual(result['finish_reason'], 'other')


def case_test(name):
    def test(self):
        self.check_case(name)
    return test


for _case in SCENARIOS:
    setattr(ResponseValidationTests, 'test_response_' + _case, case_test(_case))


if __name__ == '__main__':
    unittest.main()
