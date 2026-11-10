"""Deterministic tool contract validation with content-free rejection categories.

No prose/JSON-in-prose recovery or provider-specific finish-reason remapping.
The caller retains raw data privately and alone builds the canonical safe DTO.
"""
from learning_os.harness.contracts import TutorTurn, strict_json
from learning_os.harness.policy import canonical_instruction

FINISH_REASONS = frozenset({'tool_calls', 'stop', 'length', 'content_filter', 'function_call',
                           'missing', 'null', 'other'})
VALIDATION_FAILURES = frozenset({'none', 'response_json', 'response_envelope', 'credential_reflection',
    'usage_contract', 'model', 'choices', 'choice', 'output_limit', 'message', 'role', 'finish_reason', 'refusal',
    'tool_calls_missing', 'tool_calls_type', 'tool_call_count', 'tool_call', 'tool_type', 'tool_id',
    'tool_function', 'tool_name', 'arguments_json', 'arguments_schema', 'instruction_canonical', 'selection_not_authorized'})


def validate_tool_reply(reply, result, *, smoke, output_limit, output_tokens, request=None):
    def reject(category):
        result['validation_failure'] = category
        return None

    if not isinstance(reply, dict):
        return reject('response_envelope')
    if reply.get('model') != 'kimi-k3':
        return reject('model')
    choices = reply.get('choices')
    if not isinstance(choices, list) or len(choices) != 1:
        return reject('choices')
    choice = choices[0]
    if not isinstance(choice, dict):
        return reject('choice')
    finish = choice.get('finish_reason')
    result['finish_reason'] = ('missing' if 'finish_reason' not in choice else 'null' if finish is None
                               else finish if isinstance(finish, str) and finish in FINISH_REASONS - {'missing', 'null', 'other'}
                               else 'other')
    message = choice.get('message')
    if isinstance(message, dict):
        result['assistant_content_present'] = isinstance(message.get('content'), str) and bool(message['content'])
        result['tool_calls_present'] = 'tool_calls' in message
        calls = message.get('tool_calls')
        if isinstance(calls, list):
            result['tool_call_count'] = min(len(calls), 9)  # 9 means nine or more
    if finish == 'length' or output_tokens > output_limit:
        result['code'] = 'output_limit'
        return reject('output_limit')
    if not isinstance(message, dict):
        return reject('message')
    if message.get('role') != 'assistant':
        return reject('role')
    if message.get('refusal') not in (None,''):
        return reject('refusal')
    if finish != 'tool_calls':
        return reject('finish_reason')
    if 'tool_calls' not in message:
        return reject('tool_calls_missing')
    calls = message['tool_calls']
    if not isinstance(calls, list):
        return reject('tool_calls_type')
    if len(calls) != 1:
        return reject('tool_call_count')
    call = calls[0]
    if not isinstance(call, dict):
        return reject('tool_call')
    if call.get('type') != 'function':
        return reject('tool_type')
    if not isinstance(call.get('id'), str) or not call['id']:
        return reject('tool_id')
    function = call.get('function')
    if not isinstance(function, dict):
        return reject('tool_function')
    result['expected_tool_name_matched'] = function.get('name') == 'learning_os_tutor_turn'
    if not result['expected_tool_name_matched']:
        return reject('tool_name')
    try:
        arguments = strict_json(function.get('arguments'))
    except (ValueError, TypeError):
        result['arguments_valid'] = False
        return reject('arguments_json')
    try:
        if request is not None:
            from learning_os.surface.instruction_selection import resolve, SelectionError
            try:
                turn = resolve(arguments, request)
            except SelectionError as error:
                result['arguments_valid'] = False
                return reject(str(error))
        else:
            # Legacy literal contract remains strict for original offline probes.
            turn = TutorTurn.parse(arguments)
    except (ValueError, TypeError):
        result['arguments_valid'] = False
        return reject('arguments_schema')
    result['arguments_valid'] = True
    if smoke:
        try:
            if turn.instruction != canonical_instruction(turn.action_kind, turn.hint_level):
                return reject('instruction_canonical')
        except KeyError:
            return reject('instruction_canonical')
    result['validation_failure'] = 'none'
    return turn
