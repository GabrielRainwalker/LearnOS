import copy
import json
import tempfile
import unittest
from pathlib import Path
from dataclasses import asdict

from learning_os.harness.contracts import ponder_target
from learning_os.harness.policy import Harness, canonical_instruction, PolicyError
from learning_os.surface.projection import build_request
from learning_os.surface.instruction_selection import project, resolve, SelectionError
from tests.learning_os.test_harness import FIXTURE


class InstructionSelectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.h = Harness(Path(self.temp.name) / 'core.db')
        self.h.begin(ponder_target(), 's')

    def tearDown(self):
        self.h.close()
        self.temp.cleanup()

    def request(self):
        return project(build_request(self.h, 's'))

    def failed(self):
        self.h.submit('s', 'initial', json.dumps(FIXTURE['initial']))

    def test_closed_attempt_only_stop_and_no_teaching(self):
        r = self.request()
        self.assertEqual(r['tools'][0]['function']['parameters']['properties']['instruction_id']['enum'], ['stop'])
        for text in ('43.36', '0.2087', 'theta e', 'hint:H', 'tolerance', 'slots'):
            self.assertNotIn(text, json.dumps(r, ensure_ascii=False))
        self.assertEqual(resolve({'instruction_id': 'stop', 'diagnosis': 'none'}, r).instruction,
                         canonical_instruction('stop'))

    def test_failed_attempt_selects_exact_harness_text_and_no_mastery(self):
        self.failed()
        for level in ('H0', 'H1', 'H2', 'H3', 'H4'):
            turn = resolve({'instruction_id': 'hint:' + level, 'diagnosis': 'sem_execucao'}, self.request())
            self.assertEqual(turn.instruction, canonical_instruction('hint', level))
            self.h.validate('s', 'next', asdict(turn))
        self.assertEqual(self.h.state('s')['slots'], {})

    def test_retry_resolves_and_preserves_assistance(self):
        self.failed()
        hint = resolve({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}, self.request())
        self.h.propose('s', 'hint', asdict(hint))
        r = self.request()
        self.assertEqual(r['tools'][0]['function']['parameters']['properties']['instruction_id']['enum'], ['stop', 'retry'])
        retry = resolve({'instruction_id': 'retry', 'diagnosis': 'sem_execucao'}, r)
        self.h.propose('s', 'retry', asdict(retry))
        attempts = self.h.attempts('s')
        self.assertEqual(attempts[-1]['parent_id'], attempts[0]['id'])
        self.assertEqual(attempts[-1]['hint_level'], 'H2')
        self.assertFalse(attempts[-1]['eligible'])

    def test_incomplete_attempt_cannot_select_hint_or_retry(self):
        self.h.submit('s', 'incomplete', json.dumps({'production': 'd = pending', 'values': {}}))
        for identity in ('hint:H0', 'hint:H2', 'retry', 'reveal', 'advance', 'mastery'):
            with self.assertRaises(SelectionError):
                resolve({'instruction_id': identity, 'diagnosis': 'sem_execucao'}, self.request())

    def test_text_whitespace_localization_and_unsafe_extras_are_never_normalized(self):
        self.failed()
        for identity in ('hint:H2 ', ' hint:H2', 'H2', 'hint:h2', 'Considere a relação entre os ângulos.',
                         'Use theta = 21.68', 'hint:H5', 'hint:reveal', 'retry'):
            with self.assertRaises(SelectionError):
                resolve({'instruction_id': identity, 'diagnosis': 'sem_execucao'}, self.request())
        for field in ('instruction', 'phase', 'hint_level', 'source_visibility', 'internal_notes', 'mastery', 'slots'):
            with self.assertRaises(SelectionError):
                resolve({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao', field: 'unsafe'}, self.request())

    def test_missing_and_wrong_types_rejected(self):
        self.failed()
        for args in ({}, {'instruction_id': 'hint:H2'}, {'instruction_id': [], 'diagnosis': None},
                     {'instruction_id': 'hint:H2', 'diagnosis': None},
                     {'instruction_id': 'stop', 'diagnosis': 'sem_execucao'},
                     {'instruction_id': 'hint:H2', 'diagnosis': True}):
            with self.assertRaises(SelectionError): resolve(args, self.request())

    def test_forged_schema_and_stale_phase_fail_closed(self):
        self.failed()
        r = self.request()
        dirty = copy.deepcopy(r)
        dirty['tools'][0]['function']['parameters']['properties']['instruction_id']['enum'].append('reveal')
        with self.assertRaises(SelectionError): resolve({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}, dirty)
        turn = resolve({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}, r)
        self.h.propose('s', 'first', asdict(turn))
        with self.assertRaises(PolicyError): self.h.validate('s', 'stale', asdict(turn))

    def test_stopped_harness_remains_final_authority(self):
        r = self.request()
        stop = resolve({'instruction_id': 'stop', 'diagnosis': 'none'}, r)
        self.h.propose('s', 'stop', asdict(stop))
        with self.assertRaises(PolicyError): self.h.validate('s', 'again', asdict(stop))

    def test_literal_contract_is_exact_and_missing_action_template_is_rejected(self):
        from tests.learning_os.test_response_validation import reply
        from tests.learning_os.test_harness import proposal
        from learning_os.surface.response_validation import validate_tool_reply
        for changes in ({'instruction': canonical_instruction('hint', 'H2') + ' '},
                        {'instruction': canonical_instruction('hint', 'H2').rstrip('.')},
                        {'instruction': 'Use the relation between the angles.'},
                        {'action_kind': 'attempt'}):
            response = reply()
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = json.dumps({**proposal(), **changes})
            result = {}
            self.assertIsNone(validate_tool_reply(response, result, smoke=True, output_limit=1024, output_tokens=291))
            self.assertTrue(result['arguments_valid'])
            self.assertEqual(result['validation_failure'], 'instruction_canonical')

    def test_provider_selection_validation_uses_same_canonical_resolver(self):
        from tests.learning_os.test_response_validation import reply
        from learning_os.surface.response_validation import validate_tool_reply
        self.failed()
        for args, expected in (({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}, 'none'),
                ({'instruction_id': 'hint:H2 ', 'diagnosis': 'sem_execucao'}, 'selection_not_authorized'),
                ({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao', 'instruction': 'unsafe'}, 'arguments_schema'),
                ({'instruction_id': 'hint:H2', 'diagnosis': None}, 'arguments_schema')):
            response = reply()
            response['choices'][0]['message']['tool_calls'][0]['function']['arguments'] = json.dumps(args)
            result = {}
            turn = validate_tool_reply(response, result, smoke=True, output_limit=1024, output_tokens=291, request=self.request())
            self.assertEqual(result['validation_failure'], expected)
            self.assertEqual(turn is not None, expected == 'none')
            if turn: self.assertEqual(turn.instruction, canonical_instruction('hint', 'H2'))

    def test_hint_downgrade_and_reveal_excluded_by_current_state(self):
        self.failed()
        turn = resolve({'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}, self.request())
        self.h.propose('s', 'hint', asdict(turn))
        retry = resolve({'instruction_id': 'retry', 'diagnosis': 'sem_execucao'}, self.request())
        self.h.propose('s', 'retry', asdict(retry))
        self.h.submit('s', 'failed_retry', json.dumps(FIXTURE['initial']))
        allowed = self.request()['tools'][0]['function']['parameters']['properties']['instruction_id']['enum']
        self.assertEqual(allowed, ['stop', 'hint:H2', 'hint:H3', 'hint:H4'])
        for identity in ('hint:H0', 'hint:H1', 'hint:reveal'):
            with self.assertRaises(SelectionError):
                resolve({'instruction_id': identity, 'diagnosis': 'sem_execucao'}, self.request())

    def test_id_contract_fits_current_budget_without_truncation(self):
        from learning_os.surface.live_transport import k3_request
        self.failed()
        request = k3_request(build_request(self.h, 's', learner_production=FIXTURE['initial']['production']), lambda value: value)
        wire = json.dumps(request, ensure_ascii=False).encode()
        self.assertLessEqual(len(wire), 2560)
        self.assertEqual(request['reasoning_effort'], 'low')
        self.assertEqual(request['tools'][0]['function']['parameters']['required'], ['instruction_id', 'diagnosis'])

    def test_bound_surface_guard_cannot_accept_full_turn_in_place_of_selection(self):
        from learning_os.hermes.harness_plugin.adapter import Adapter, _MockSurfaceBinding
        from tests.learning_os.test_harness import proposal
        self.failed()
        adapter = Adapter()
        adapter.bind_surface(self.h, 's', 'logical', self.request(), lambda: None, 'admission', binding=_MockSurfaceBinding())
        adapter.pre_llm_call(session_id='s', turn_id='runtime', user_message='continue', conversation_history=[])
        result = adapter.pre_tool_call('learning_os_tutor_turn', proposal(), session_id='s', turn_id='runtime', tool_call_id='call')
        self.assertEqual(result['action'], 'block')
        self.assertEqual(self.h.state('s')['phase'], 'Diagnose')
        self.assertEqual(self.h.state('s')['slots'], {})

    def test_bound_surface_direct_dispatch_tickets_bind_resolved_canonical_text(self):
        from learning_os.hermes.harness_plugin.adapter import Adapter, _MockSurfaceBinding
        self.failed()
        adapter = Adapter()
        adapter.bind_surface(self.h, 's', 'logical', self.request(), lambda: None, 'admission', binding=_MockSurfaceBinding())
        adapter.pre_llm_call(session_id='s', turn_id='runtime', user_message='continue', conversation_history=[])
        args = {'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}
        guarded = adapter.pre_tool_call('learning_os_tutor_turn', args, session_id='s', turn_id='runtime', tool_call_id='call')
        self.assertEqual(guarded['action'], 'modify')
        canonical = guarded['args']
        self.assertEqual(canonical, args)
        self.assertNotIn('instruction', canonical)
        # Without the actual runtime execution frame this still cannot commit.
        self.assertFalse(adapter.handle(canonical, session_id='s')['ok'])
        self.assertEqual(self.h.state('s')['phase'], 'Diagnose')

    def test_direct_selection_dispatch_consumes_ticket_once(self):
        from learning_os.hermes.harness_plugin.adapter import Adapter, _MockSurfaceBinding
        self.failed()
        adapter = Adapter()
        adapter.bind_surface(self.h, 's', 'logical', self.request(), lambda: None, 'admission', binding=_MockSurfaceBinding())
        ids = dict(session_id='s', turn_id='runtime', tool_call_id='call')
        adapter.pre_llm_call(session_id='s', turn_id='runtime', user_message='continue', conversation_history=[])
        args = {'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}
        guarded = adapter.pre_tool_call('learning_os_tutor_turn', args, **ids)
        result = adapter.tool_execution('learning_os_tutor_turn', guarded['args'],
            lambda value: adapter.handle(value, session_id='s'), **ids)
        self.assertTrue(result['ok'])
        self.assertEqual(result['instruction'], canonical_instruction('hint', 'H2'))
        replay = adapter.tool_execution('learning_os_tutor_turn', args,
            lambda value: adapter.handle(value, session_id='s'), **ids)
        self.assertFalse(json.loads(replay)['ok'])
        self.assertEqual(self.h.state('s')['slots'], {})

    def test_direct_selection_ticket_denies_changed_id(self):
        from learning_os.hermes.harness_plugin.adapter import Adapter, _MockSurfaceBinding
        self.failed()
        adapter = Adapter()
        adapter.bind_surface(self.h, 's', 'logical', self.request(), lambda: None, 'admission', binding=_MockSurfaceBinding())
        ids = dict(session_id='s', turn_id='runtime', tool_call_id='call')
        adapter.pre_llm_call(session_id='s', turn_id='runtime', user_message='continue', conversation_history=[])
        adapter.pre_tool_call('learning_os_tutor_turn', {'instruction_id': 'hint:H2', 'diagnosis': 'sem_execucao'}, **ids)
        result = adapter.tool_execution('learning_os_tutor_turn', {'instruction_id': 'hint:H4', 'diagnosis': 'sem_execucao'},
            lambda value: adapter.handle(value, session_id='s'), **ids)
        self.assertFalse(json.loads(result)['ok'])
        self.assertEqual(self.h.state('s')['phase'], 'Diagnose')

    def test_certifier_records_timeout_masked_by_cleanup_without_raw_exception(self):
        import subprocess
        from learning_os.surface.instruction_certification import infrastructure_failure
        error = PermissionError('PRIVATE_MODEL_AND_CREDENTIAL_SENTINEL')
        error.winerror = 32
        error.__context__ = subprocess.TimeoutExpired(['PRIVATE_MODEL_AND_CREDENTIAL_SENTINEL'], 600)
        result = infrastructure_failure(error)
        self.assertEqual(result, {'blocker': 'certification_infrastructure_failure',
                                 'suite_timeout': True, 'timeout_seconds': 600, 'cleanup_file_in_use': True})
        self.assertNotIn('PRIVATE', json.dumps(result))
