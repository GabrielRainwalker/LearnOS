"""Public workspace views and practice entry use the existing catalog/harness."""
import json
import tempfile
import unittest
from pathlib import Path

from learning_os.surface.catalog_session import CatalogSession, CatalogDevelopmentPermit
from learning_os.harness.session_lifecycle import _ClosureProof
from tests.learning_os.domain_integration_fixture import prepared


class WorkspaceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='learning-os-m6c-workspace-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        harness, self.package = prepared(self.root/'learning-os.sqlite3', close_attempts=False); harness.close()
        self.permit = CatalogDevelopmentPermit({}, self.root, workspace=True)
        self.s = CatalogSession(self.root/'learning-os.sqlite3', self.root/'surface.sqlite3', None, self.permit)
        self.addCleanup(lambda: self.s.close())
        self.events = []; self.s.on_source_close = lambda *args: self.events.append(args)

    def select(self, logical='ponder-item-1', entry='practice'):
        item = next(e for e in self.s.catalog()['exercises'] if e['logical_id'] == logical)
        request = self.s.catalog()['request_id']
        self.s.navigate(request, 'select', json.dumps({'exercise': item['id'], 'entry': entry}))
        return request

    def commit(self, request):
        self.s.browser_closed(request, 'navigate', _ClosureProof(self.events[-1][2]))
        self.s.prepare_view()

    def test_public_view_has_grounded_locators_without_source_or_private_values(self):
        data = self.s.workspace()
        self.assertEqual(len(data['activities']), 2)
        ponder = next(a for a in data['activities'] if a['logical_id'] == 'ponder-item-1')
        self.assertEqual(ponder['reading']['authority'], 'regression_only')
        self.assertEqual(ponder['reading']['locators'][0]['start'], 134)
        arithmetic = next(a for a in data['activities'] if a['logical_id'] == 'kiselev-p25-addition')
        self.assertEqual(arithmetic['reading']['locators'][0]['pdf_page'], 25)
        self.assertEqual(arithmetic['reading']['locators'][0]['printed_page'], '9')
        self.assertEqual(arithmetic['reading']['locators'][0]['start'], 338)
        wire = json.dumps(data)
        for forbidden in ('verbatim', 'worked_solution', 'tolerances', 'instruction_choices', 'verification_json', 'values_json'):
            self.assertNotIn(forbidden, wire)
        self.assertEqual(data['mode'], 'offline_synthetic_tutor')

    def test_practice_entry_is_not_activated_until_owned_context_closes(self):
        request = self.select()
        self.assertFalse(self.s.admission_open)
        self.assertEqual(self.s.harness.attempts('p'), [])
        self.commit(request)
        state = self.s.progress()
        self.assertEqual(state['entry_mode'], 'practice')
        self.assertFalse(state['source_available'])
        self.assertIn('start', state['operations'])
        self.assertEqual(self.s.harness.attempts('p'), [])

    def test_practice_start_still_requires_revocation_and_verified_browser_destruction(self):
        self.commit(self.select())
        request = self.s.progress()['request_id']
        self.assertEqual(self.s.operate(request, 'start'), {'status': 'closure_pending'})
        self.assertEqual(self.s.harness.attempts('p'), [])
        with self.assertRaises(ValueError): self.s.browser_closed(request, 'start', None)
        self.assertEqual(self.s.harness.attempts('p'), [])
        self.s.browser_closed(request, 'start', _ClosureProof(self.events[-1][2]))
        self.assertEqual(len(self.s.harness.attempts('p')), 1)
        self.assertEqual(self.s.progress()['phase'], 'ClosedAttempt')
        self.assertEqual(self.s.harness.state('p')['slots'], {})

    def test_reading_entry_retains_existing_source_workflow(self):
        self.commit(self.select(entry='reading'))
        self.assertTrue(self.s.progress()['source_available'])
        self.assertTrue(self.s.source_delivery_allowed())
        self.assertTrue(self.s.harness.source_view('p')['evidence'])

    def test_practice_entry_and_attempt_identity_survive_restart(self):
        self.commit(self.select())
        self.s.close()
        self.s = CatalogSession(self.root/'learning-os.sqlite3', self.root/'surface.sqlite3', None, self.permit)
        self.assertEqual(self.s.progress()['entry_mode'], 'practice')
        self.assertFalse(self.s.source_delivery_allowed())
        self.assertEqual(self.s.harness.attempts('p'), [])

    def test_no_entry_mode_can_erase_prior_answer_exposure(self):
        from learning_os.ingestion.catalog import expose
        expose(self.s.harness._store, self.package, 'answer_page', 'synthetic-exposure')
        self.commit(self.select('kiselev-p25-addition'))
        self.assertTrue(self.s.harness.answer_exposed('a'))
        item = next(a for a in self.s.workspace()['activities'] if a['logical_id'] == 'kiselev-p25-addition')
        self.assertTrue(item['progress']['prior_answer_exposure'])
        self.assertEqual(item['progress']['review_status'], 'unavailable')

    def test_unknown_modes_and_extra_fields_cannot_change_state(self):
        item = self.s.catalog()['exercises'][0]
        for body in ({'exercise':item['id'],'entry':'reveal'}, {'exercise':item['id'],'entry':'practice','mastered':True}):
            with self.assertRaises(ValueError): self.s.navigate(self.s.catalog()['request_id'], 'select', json.dumps(body))
        self.assertEqual(self.events, [])

    def test_legacy_catalog_does_not_accept_new_entry_fields_or_views(self):
        self.s.workspace_mode = False
        with self.assertRaises(ValueError): self.select()
        with self.assertRaises(ValueError): self.s.workspace()

    def test_aborted_selection_does_not_persist_a_new_mode_or_attempt(self):
        self.select()
        self.s.close()
        self.s = CatalogSession(self.root/'learning-os.sqlite3', self.root/'surface.sqlite3', None, self.permit)
        self.assertIsNone(self.s.active_id)
        self.assertEqual(self.s.harness.attempts('p'), [])
        self.assertEqual(self.s.navigation.execute('SELECT count(*) FROM workspace_entries').fetchone()[0], 0)

    def test_workspace_does_not_expand_closed_model_context(self):
        from learning_os.surface.projection import build_request
        from tests.learning_os.test_harness import FIXTURE
        self.commit(self.select())
        identity=self.s.progress()['request_id'];self.s.operate(identity,'start')
        self.s.browser_closed(identity,'start',_ClosureProof(self.events[-1][2]))
        self.s.harness.submit('p','synthetic-initial',json.dumps(FIXTURE['initial']))
        request=build_request(self.s.harness,'p',learner_production=FIXTURE['initial']['production'])
        wire=json.dumps(request)
        for forbidden in ('workspace','regression_only','prior_answer_exposure','unmet_requirements','PDF 25'):
            self.assertNotIn(forbidden,wire)

    def test_progress_contains_same_read_only_view_without_background_authority(self):
        self.commit(self.select())
        public=self.s.progress()
        self.assertEqual(public['workspace'],self.s.workspace())
        self.assertEqual(self.s.harness.attempts('p'),[])
        self.assertEqual(self.s.harness.state('p')['slots'],{})

    def test_next_step_never_reopens_source_or_creates_an_attempt(self):
        data=self.s.workspace();p=next(a for a in data['activities'] if a['logical_id']=='ponder-item-1')
        self.assertEqual(p['next_action']['kind'],'choose_entry')
        self.assertEqual(p['reading']['recommendation'],'optional_before_closed_attempt')
        self.commit(self.select());identity=self.s.progress()['request_id'];self.s.operate(identity,'start')
        self.s.browser_closed(identity,'start',_ClosureProof(self.events[-1][2]))
        before=self.s.harness.attempts('p')
        self.s.harness.submit('p','partial',json.dumps({'production':'Ainda calculando','values':{}}))
        after=self.s.harness.attempts('p');data=self.s.workspace()
        p=next(a for a in data['activities'] if a['logical_id']=='ponder-item-1')
        self.assertEqual(p['next_action']['kind'],'continue_attempt')
        self.assertEqual(p['reading']['recommendation'],'closed_unavailable')
        self.assertEqual(p['next_action']['allowed_operations_authority'],'existing_session_operations')
        self.assertEqual(self.s.harness.attempts('p'),after);self.assertEqual(before[0]['id'],after[0]['id'])

    def test_supported_gap_and_stopped_session_receive_safe_read_only_next_steps(self):
        from tests.learning_os.test_harness import FIXTURE
        self.commit(self.select());identity=self.s.progress()['request_id'];self.s.operate(identity,'start')
        self.s.browser_closed(identity,'start',_ClosureProof(self.events[-1][2]))
        self.s.harness.submit('p','incorrect',json.dumps(FIXTURE['initial']))
        item=lambda:next(a for a in self.s.workspace()['activities'] if a['logical_id']=='ponder-item-1')
        self.assertEqual(item()['next_action']['kind'],'authorized_intervention')
        self.s.harness.finish_complete('p','finish')
        self.assertEqual(item()['next_action']['kind'],'new_evidence_required')
        self.assertEqual(item()['reading']['recommendation'],'ended_reading_requires_separate_context')
        self.assertEqual(self.s.harness.state('p')['slots'],{})


if __name__ == '__main__': unittest.main()
