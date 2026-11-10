"""An already accepted canonical retry needs no second model generation."""
import json
import unittest
from unittest.mock import patch
from tests.learning_os import test_workspace as fixture
from tests.learning_os.test_harness import FIXTURE
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.surface.catalog_session import CatalogSession


class NoGeneration:
    def run(self,*args):raise AssertionError('generation_not_authorized_for_canonical_retry')


class TrustedRetryTests(unittest.TestCase):
    setUp=fixture.WorkspaceTests.setUp
    select=fixture.WorkspaceTests.select
    commit=fixture.WorkspaceTests.commit

    def hint(self,level='H1'):
        self.commit(self.select());identity=self.s.progress()['request_id'];self.s.operate(identity,'start')
        self.s.browser_closed(identity,'start',_ClosureProof(self.events[-1][2]))
        self.s.harness.submit('p','incorrect',json.dumps(FIXTURE['initial']))
        self.s.harness.propose('p','hint',{'phase':'Diagnose','action_kind':'hint','hint_level':level,
            'source_visibility':'hidden','diagnosis':'sem_execucao','instruction':self.s.harness.canonical('p','hint',level)})
        self.s.session.runtime=NoGeneration();return self.s.progress()['request_id']

    def test_accepted_h1_retry_reuses_harness_authority_without_a_generation(self):
        identity=self.hint();before=self.s.harness.attempts('p')
        receipt=self.s.operate(identity,'continue')
        self.assertEqual(receipt,{'status':'accepted','instruction':self.s.harness.canonical('p','retry')})
        after=self.s.harness.attempts('p');self.assertEqual(len(after),2)
        self.assertEqual(after[-1]['parent_id'],before[0]['id']);self.assertEqual(after[-1]['hint_level'],'H1')
        self.assertEqual(self.s.operate(identity,'continue'),receipt)
        self.assertEqual(self.s.harness.attempts('p'),after)
        result=self.s.harness.submit('p','correction',json.dumps(FIXTURE['correction']))
        self.assertFalse(result['eligible']);self.assertEqual(self.s.harness.state('p')['slots'],{})

    def test_h2_does_not_get_downgraded_or_replaced_by_h1(self):
        identity=self.hint('H2');self.assertEqual(self.s.operate(identity,'continue')['status'],'accepted')
        self.assertEqual(self.s.harness.state('p')['hint_level'],'H2')
        self.assertEqual(self.s.harness.attempts('p')[-1]['hint_level'],'H2')

    def test_restart_after_retry_commit_does_not_duplicate_attempt_or_generation(self):
        identity=self.hint()
        with patch.object(self.s.session,'_finish',side_effect=SystemExit('synthetic crash')):
            with self.assertRaises(SystemExit):self.s.operate(identity,'continue')
        before=self.s.harness.attempts('p');self.assertEqual(len(before),2)
        self.s.close();self.s=CatalogSession(self.root/'learning-os.sqlite3',self.root/'surface.sqlite3',NoGeneration(),self.permit)
        self.assertEqual(self.s.harness.attempts('p'),before)
        self.assertEqual(self.s.operate(identity,'continue')['status'],'accepted')
        self.assertEqual(self.s.harness.attempts('p'),before)

    def test_legacy_surface_keeps_its_existing_runtime_path(self):
        identity=self.hint();self.s.session.trusted_retry=False
        self.assertEqual(self.s.operate(identity,'continue')['status'],'withheld')
        self.assertEqual(len(self.s.harness.attempts('p')),1)


if __name__=='__main__':unittest.main()
