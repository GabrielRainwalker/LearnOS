"""Human-usable proof lifecycle through owned Edge; actual Hermes for H1."""
import argparse
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from datetime import datetime,timedelta,timezone
from tests.learning_os import test_library_session as fixture
from tests.learning_os import workspace_browser_checks as workspace
from tests.learning_os import catalog_browser_checks as prior
from learning_os.ingestion import derived_practice,library
from learning_os.surface.offline_provider import KimiMock
from learning_os.surface.live_transport import OwnedMockForwardingRuntime
from learning_os.surface.catalog_session import CatalogDevelopmentPermit

PATHS=None
MEASUREMENTS=[]


class ReviewBrowserTests(unittest.TestCase):
    state_prefix='learning-os-m6c-review-browser-'
    setUpClass=classmethod(fixture.LibrarySessionTests.setUpClass.__func__)
    setup_fixture=fixture.LibrarySessionTests.setUp
    spans_for=fixture.LibrarySessionTests.spans_for
    draft=fixture.LibrarySessionTests.draft
    approve=fixture.LibrarySessionTests.approve
    begin=fixture.LibrarySessionTests.begin
    cmd=workspace.WorkspaceBrowserTests.cmd
    http=prior.CatalogBrowserTests.http
    launch=workspace.WorkspaceBrowserTests.launch
    shutdown=prior.CatalogBrowserTests.shutdown

    def setUp(self):
        self.setup_fixture();self.home=Path(self.temp.name);workspace.PATHS=PATHS;prior.PATHS=PATHS
        _,parent=self.begin(logical='original-reference')
        library.private_view(self.h._store,parent,'answer_page','original-exposure')
        for sid,operands in [('review-goal',[4,9]),('novel-task',[5,11])]:
            key=derived_practice.draft(self.h._store,parent,sid,{'operands':operands},'fluente')
            self.approve(key);self.h.begin_library(sid,key)
        self.peer=KimiMock(self.home).__enter__();self.addCleanup(lambda:self.peer.__exit__(None,None,None))
        self.runtime=OwnedMockForwardingRuntime(PATHS.hermes_source,PATHS.hermes_python,PATHS.hermes_site_packages,
            self.peer.target,self.home/'surface.sqlite3');self.addCleanup(self.runtime.close)
        self.permit=CatalogDevelopmentPermit({},self.home,workspace=True)
        self.s=self.surface=self.coordinator=None;self.checks=[];self.addCleanup(self.shutdown);self.launch()

    def submit(self,a,b,total=None):
        value=a+b if total is None else total
        self.cmd('submit',data={'production':f'{a}+{b}={value}','values':{'total':str(value)}},
                 status='Verificação numérica aceita' if value==a+b else 'Instrução aceita')

    def initial(self):
        self.cmd('select',exercise='review-goal',entry='practice');self.cmd('start')
        self.cmd('save',data={'production':'OLD_TASK_DRAFT','values':{'total':'13'}})
        self.submit(4,9);self.cmd('review_finish')
        self.cmd('review_status',expected='Revisão ainda não autorizada',novel=True,retrieve=False,mastered=False)

    def novel(self):
        option=next(c for c in self.s.progress()['review']['novel_candidates'] if c['logical_id']=='novel-task')
        self.cmd('novel',label=option['title']+' · '+option['logical_id'])
        self.cmd('library_view',field='total',production='',phase='ClosedAttempt')
        self.cmd('review_context',absent=['4+9=13','OLD_TASK_DRAFT'])
        self.assertEqual(self.s.progress()['parameters']['operands'],[5,11])
        self.assertEqual(self.s.harness.attempts('novel-task'),[])

    def test_complete_goal_novel_later_retrieval_and_explicit_due_review(self):
        self.initial();old={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.cmd('popup');self.novel()
        self.assertEqual(self.http('/api/session/progress',old)[0],403)
        self.submit(5,11);self.cmd('review_finish');self.cmd('review_status',expected='outra abertura',retrieve=False,novel=False)
        attempts=self.s.harness.attempts('review-goal');self.shutdown();self.launch()
        self.assertEqual(self.s.harness.attempts('review-goal'),attempts)
        self.cmd('review_status',expected='Revisão ainda não autorizada',retrieve=True)
        self.cmd('retrieve');self.cmd('library_view',field='total',production='',phase='ClosedAttempt')
        self.cmd('review_context',absent=['4+9=13','5+11=16','OLD_TASK_DRAFT'])
        self.submit(4,9);self.cmd('review_finish');self.cmd('review_status',expected='Escolha uma data futura',mastered=True)
        self.assertEqual(len(set(self.s.harness.state('review-goal')['slots'].values())),3)
        chosen=datetime.now(timezone.utc)+timedelta(days=2)
        local=chosen.astimezone().strftime('%Y-%m-%dT%H:%M')
        self.cmd('schedule_review',date=local);self.cmd('reload')
        planned=self.s.progress()['review']['schedules'][0]['due_at']
        after=datetime.fromisoformat(planned.replace('Z','+00:00'))+timedelta(seconds=1)
        self.shutdown()
        with patch('learning_os.harness.reviews.now',return_value=after):
            self.launch();self.cmd('review_status',expected='A data escolhida chegou',retrieve=True)
            self.cmd('retrieve');self.cmd('review_context',absent=['4+9=13','5+11=16','OLD_TASK_DRAFT'])
            self.submit(4,9);self.cmd('review_finish')
            self.cmd('review_status',expected='Nenhuma nova data',retrieve=False,mastered=True)
            self.assertEqual(len(self.s.progress()['review']['schedules']),1)
            self.assertEqual(len(self.s.harness.state('review-goal')['slots']),3)
            self.cmd('inspect',absent='SOLUTION:')
        self.assertEqual(self.peer.calls,[])
        self.assertTrue(self.s.harness.answer_exposed('original-reference'))

    def test_assisted_novel_uses_actual_hermes_once_and_cannot_complete_proofs(self):
        self.initial();self.novel();self.submit(5,11,15);self.cmd('continue');self.submit(5,11)
        self.cmd('library_finish',expected='Correção assistida')
        self.cmd('review_status',expected='Revisão ainda não autorizada',retrieve=False,mastered=False)
        self.cmd('inspect',absent='SOLUTION:');self.assertEqual(len(self.peer.calls),1)
        self.assertEqual(set(self.s.harness.state('review-goal')['slots']),{'closed_production'})
        for forbidden in ('SOLUTION:','4+9=13','OLD_TASK_DRAFT','EXERCISE:','review_schedules','attempt_roles','source_claim_ids'):
            self.assertNotIn(forbidden,self.peer.calls[0]['wire'].decode())

    def test_fresh_novel_task_never_reinjects_an_earlier_h1_or_abandoned_draft(self):
        from learning_os.harness.exercise_catalog import binding
        original=binding(self.h._store,'original-reference')['package_hash']
        key=derived_practice.draft(self.h._store,original,'third-task',{'operands':[7,12]},'fluente')
        self.approve(key);self.h.begin_library('third-task',key)
        self.initial();self.novel();old_request=self.s.progress()['request_id']
        self.submit(5,11,15);self.cmd('continue')
        self.cmd('save',data={'production':'OLD_ASSISTED_DRAFT','values':{'total':'16'}})
        old_hint=self.s.harness.canonical('review-goal','hint','H1');self.cmd('review_finish')
        old=self.s.harness.attempts('review-goal')
        candidate=next(c for c in self.s.progress()['review']['novel_candidates'] if c['logical_id']=='third-task')
        self.cmd('novel',label=candidate['title']+' · '+candidate['logical_id'])
        self.cmd('replay_prior_action',identity=old_request,
            body=json.dumps({'production':'5+11=15','values':{'total':'15'}},separators=(',',':')),old_hint=old_hint)
        self.cmd('review_context',absent=['4+9=13','5+11=15','OLD_ASSISTED_DRAFT'],instructions_absent=[old_hint])
        self.cmd('reload');self.cmd('review_context',absent=['4+9=13','5+11=15','OLD_ASSISTED_DRAFT'],instructions_absent=[old_hint])
        self.assertEqual(self.s.harness.attempts('review-goal')[:-1],old)
        self.assertEqual(self.s.harness._store.db.execute('SELECT production FROM evidence_draft_archive').fetchone()[0],'OLD_ASSISTED_DRAFT')
        self.submit(7,12);self.cmd('review_finish');self.cmd('inspect',absent='OLD_ASSISTED_DRAFT')
        self.assertEqual(set(self.s.harness.state('review-goal')['slots']),{'closed_production','novel_execution'})
        self.assertEqual(len(self.peer.calls),1)

    def tearDown(self):MEASUREMENTS.append({'scenario':self._testMethodName,'checks':self.checks,'mock_calls':len(self.peer.calls)})


def main():
    global PATHS
    parser=argparse.ArgumentParser()
    for name in ('hermes-source','hermes-python','hermes-site-packages','browser-node','browser-node-modules','browser-executable'):
        parser.add_argument('--'+name,required=True,type=Path)
    parser.add_argument('--test',action='append');parser.add_argument('--report',type=Path);PATHS=parser.parse_args()
    suite=unittest.TestSuite(ReviewBrowserTests(n) for n in PATHS.test) if PATHS.test else unittest.defaultTestLoader.loadTestsFromTestCase(ReviewBrowserTests)
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    report={'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'skips':len(result.skipped),
            'browser_checks':sum(len(m['checks']) for m in MEASUREMENTS),'scenarios':MEASUREMENTS,'real_kimi_calls':0}
    if PATHS.report:PATHS.report.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
    if not result.wasSuccessful() or result.skipped:raise SystemExit(1)


if __name__=='__main__':main()
