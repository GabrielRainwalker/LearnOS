"""Trusted harness session lifecycle. Actual browser proofs have separate tests."""
import json
import tempfile
import unittest
from pathlib import Path
from dataclasses import asdict

from learning_os.harness.policy import Harness, PolicyError
from learning_os.harness.contracts import ponder_target
from learning_os.surface.projection import build_request
from learning_os.surface.instruction_selection import project, resolve, SelectionError
from tests.learning_os.test_harness import FIXTURE, proposal


def unit_proof(token):
    # Unit fixture only. Production issues this only after the owned Job drains.
    from learning_os.harness.session_lifecycle import _ClosureProof
    return _ClosureProof(token)


class CompleteSessionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)/'core.db'
        self.h = Harness(self.path)
        self.addCleanup(lambda: self.h.close())
        self.h.begin_complete('s')

    def tearDown(self): self.h.close(); self.temp.cleanup()

    def start(self):
        token = self.h.revoke_source('s', 'start')
        return self.h.start_closed('s', 'start', unit_proof(token))

    def submit(self, data=None, request='initial'):
        return self.h.submit('s', request, json.dumps(data or FIXTURE['initial']))

    def hint_retry(self):
        self.h.propose('s','hint',proposal())
        self.h.propose('s','retry',proposal('Intervene','retry','H2'))

    def test_new_session_input_has_source_and_no_attempt(self):
        s = self.h.state('s')
        self.assertEqual((s['phase'],s['source_visibility']),('Input','visible'))
        self.assertEqual(self.h.attempts('s'),[])
        self.assertEqual(len(self.h.source_view('s')['evidence']),2)

    def test_both_revocation_and_browser_proof_required(self):
        with self.assertRaises(PolicyError): self.h.start_closed('s','x',unit_proof('invented'))
        token = self.h.revoke_source('s','start')
        with self.assertRaises(PolicyError): self.h.source_view('s')
        for proof in (None, {'token':token}, unit_proof('wrong')):
            with self.assertRaises(PolicyError): self.h.start_closed('s','start',proof)
        self.assertEqual(self.h.state('s')['phase'],'Input')
        self.assertEqual(self.h.attempts('s'),[])
        self.h.start_closed('s','start',unit_proof(token))
        self.assertEqual(self.h.state('s')['phase'],'ClosedAttempt')

    def test_revocation_is_durable_and_duplicate_start_is_idempotent(self):
        token=self.h.revoke_source('s','start')
        self.assertEqual(self.h.revoke_source('s','start'),token)
        with self.assertRaises(PolicyError): self.h.revoke_source('s','different')
        self.h.close(); self.h=Harness(self.path)
        with self.assertRaises(PolicyError): self.h.source_view('s')
        self.h.start_closed('s','start',unit_proof(token))
        identity=self.h.state('s')['current_attempt']
        self.h.start_closed('s','start',None)
        self.assertEqual(self.h.state('s')['current_attempt'],identity)
        self.assertEqual(len(self.h.attempts('s')),1)

    def test_source_cannot_reopen_after_attempt_started(self):
        self.start()
        for operation in (lambda:self.h.source_view('s'),lambda:self.h.reopen_input('s'),
                          lambda:self.h.revoke_source('s','again')):
            with self.assertRaises(PolicyError): operation()

    def test_submitting_while_input_is_forbidden(self):
        with self.assertRaises(PolicyError): self.submit()
        self.assertEqual(self.h.attempts('s'),[])

    def test_missing_or_tampered_persisted_evidence_fails_closed(self):
        self.h._store.db.execute("UPDATE source_evidence SET verbatim='unsafe'")
        with self.assertRaises(PolicyError): self.h.source_view('s')
        with self.assertRaises(PolicyError): self.h.revoke_source('s','start')
        self.assertEqual(self.h.attempts('s'),[])

    def test_legacy_resume_never_rewinds_or_changes_attempt(self):
        other=Harness(Path(self.temp.name)/'legacy.db')
        try:
            other.begin(ponder_target(),'old')
            before=other.submit('old','partial',json.dumps({'production':'d = pending','values':{}}))
            other.begin_complete('old')
            self.assertEqual(other.attempt(before['id']),before)
            self.assertEqual(other.state('old')['phase'],'ClosedAttempt')
            self.assertEqual(other.complete_summary('old')['reading_provenance'],'legacy_unrecorded')
            with self.assertRaises(PolicyError): other.source_view('old')
        finally: other.close()

    def test_independent_success_records_only_existing_evidence(self):
        self.start()
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'two_theta_deg':43.36}}
        self.submit(data)
        s=self.h.complete_summary('s')
        self.assertEqual(s['result'],'independent_numerical_success')
        self.assertTrue(s['independent_evidence_recorded'])
        self.assertFalse(s['mastery_requirements_met'])
        self.assertEqual(set(self.h.state('s')['slots']),{'closed_production'})
        self.assertEqual(s['review_status'],'unavailable')

    def test_assisted_correction_does_not_grant_mastery(self):
        self.start(); initial=self.submit(); self.hint_retry()
        corrected=self.submit(FIXTURE['correction'],'correction')
        self.assertEqual(corrected['parent_id'],initial['id'])
        s=self.h.complete_summary('s')
        self.assertEqual(s['result'],'assisted_correction')
        self.assertFalse(s['independent_evidence_recorded'])
        self.assertFalse(s['mastery_requirements_met'])
        self.assertEqual(self.h.state('s')['slots'],{})
        with self.assertRaises(PolicyError): self.h.request_schedule('s')

    def test_incomplete_identity_survives_restart(self):
        self.start()
        a=self.submit({'production':'d = pending','values':{'dhkl_nm':.2087}})
        self.h.close(); self.h=Harness(self.path)
        b=self.submit({'production':'theta = pending','values':{'theta_deg':21.68}},'part2')
        self.assertEqual(a['id'],b['id'])
        self.assertEqual(b['hint_level'],'none')
        self.assertIsNone(b['diagnosis'])
        self.assertEqual(self.h.complete_summary('s')['result'],'incomplete_work')

    def test_wrong_other_quantity_has_no_targeted_hint(self):
        self.start()
        data={**FIXTURE['initial'],'values':{**FIXTURE['initial']['values'],'dhkl_nm':.9}}
        self.submit(data)
        self.assertEqual(self.h.complete_choices('s'),['stop'])
        self.assertEqual(self.h.complete_summary('s')['result'],'unsupported_gap')
        decision=self.h.propose('s','bad-hint',proposal())
        self.assertEqual(decision.status,'regenerate')
        self.assertEqual(self.h.state('s')['hint_level'],'none')

    def test_one_targeted_intervention_for_same_gap(self):
        self.start(); self.submit(); self.hint_retry()
        self.submit(FIXTURE['initial'],'still-wrong')
        self.assertEqual(self.h.complete_choices('s'),['stop'])
        decision=self.h.propose('s','repeat-hint',proposal(hint='H3'))
        self.assertEqual(decision.status,'regenerate')
        self.assertEqual(self.h.state('s')['hint_level'],'H2')

    def test_other_diagnosis_not_rewritten_into_supported_intervention(self):
        self.start(); self.submit()
        self.assertEqual(self.h.propose('s','other',proposal(diagnosis='sem_modelo')).status,'regenerate')
        self.assertIsNone(self.h.attempt(self.h.state('s')['current_attempt'])['diagnosis'])

    def test_model_ids_remain_state_authorized(self):
        self.start(); self.submit()
        request=project(build_request(self.h,'s'))
        turn=resolve({'instruction_id':'hint:H2','diagnosis':'sem_execucao'},request)
        self.h.propose('s','hint',asdict(turn))
        retry=resolve({'instruction_id':'retry','diagnosis':'sem_execucao'},project(build_request(self.h,'s')))
        self.h.propose('s','retry',asdict(retry))
        self.submit(FIXTURE['initial'],'again')
        request=project(build_request(self.h,'s'))
        for identity in ('hint:H2','hint:H4','reveal','mastery','invented'):
            with self.assertRaises(SelectionError): resolve({'instruction_id':identity,'diagnosis':'sem_execucao'},request)

    def test_closed_request_has_no_source_or_private_summary(self):
        self.start()
        wire=json.dumps(project(build_request(self.h,'s')),ensure_ascii=False)
        for text in ('nλ = 2d','dhkl = a/√','source_evidence','mastery_requirements_met','43.36','tolerance'):
            self.assertNotIn(text,wire)

    def test_save_draft_does_not_submit_or_grant_evidence(self):
        self.start()
        raw={'revision':0,'production':'d = pending','values':{'dhkl_nm':'0,2'}}
        r=self.h.save_draft('s','save',raw)
        self.assertEqual(r['revision'],1)
        a=self.h.attempt(self.h.state('s')['current_attempt'])
        self.assertEqual(a['production'],'')
        self.assertEqual(a['values'],{})
        self.assertFalse(a['eligible'])
        self.assertEqual(self.h.state('s')['slots'],{})

    def test_draft_restart_replay_and_conflict(self):
        self.start()
        raw={'revision':0,'production':'learner text','values':{}}
        first=self.h.save_draft('s','save',raw)
        self.assertEqual(self.h.save_draft('s','save',raw),first)
        self.h.close(); self.h=Harness(self.path)
        self.assertEqual(self.h.draft('s')['production'],'learner text')
        with self.assertRaises(PolicyError): self.h.save_draft('s','save',{**raw,'production':'different'})
        with self.assertRaises(PolicyError): self.h.save_draft('s','new',raw)

    def test_draft_extra_fields_and_wrong_phase_rejected(self):
        raw={'revision':0,'production':'x','values':{}}
        with self.assertRaises(ValueError): self.h.save_draft('s','save',raw)
        self.start()
        for extra in ('attempt_id','mastery','hint_level','source_visibility'):
            with self.assertRaises(ValueError): self.h.save_draft('s','save',{**raw,extra:True})

    def test_capture_clears_draft_in_same_transaction(self):
        self.start()
        self.h.save_draft('s','save',{'revision':0,'production':'d = pending','values':{}})
        self.submit({'production':'d = pending','values':{}},'submit')
        self.assertEqual(self.h.draft('s')['production'],'')
        self.assertEqual(self.h.draft('s')['revision'],0)

    def test_finish_correct_session_and_restart_summary(self):
        self.start(); self.submit(); self.hint_retry(); self.submit(FIXTURE['correction'],'correct')
        self.h.finish_complete('s','finish')
        before=self.h.complete_summary('s')
        self.h.finish_complete('s','finish')
        self.h.close(); self.h=Harness(self.path)
        self.assertEqual(self.h.complete_summary('s'),before)
        self.assertTrue(before['closed'])
        with self.assertRaises(PolicyError): self.submit(request='after-stop')

    def test_finish_input_requires_both_boundaries(self):
        with self.assertRaises(PolicyError): self.h.finish_complete('s','finish')
        token=self.h.revoke_source('s','finish')
        self.h.finish_complete('s','finish',unit_proof(token))
        self.assertTrue(self.h.complete_summary('s')['closed'])
        self.assertEqual(self.h.attempts('s'),[])
        with self.assertRaises(PolicyError): self.h.source_view('s')

    def test_tutor_stop_does_not_reclassify_supported_gap(self):
        self.start();self.submit()
        turn=proposal('Diagnose','stop','none',diagnosis=None)
        self.assertEqual(self.h.propose('s','tutor-stop',turn).status,'accepted')
        self.assertEqual(self.h.complete_summary('s')['result'],'incorrect_work')

    def test_tutor_stop_after_hint_does_not_reclassify_pending_retry(self):
        self.start();self.submit()
        self.h.propose('s','hint',proposal())
        turn=proposal('Intervene','stop','H2',diagnosis=None)
        self.assertEqual(self.h.propose('s','tutor-stop',turn).status,'accepted')
        self.assertEqual(self.h.complete_summary('s')['result'],'incorrect_work')

