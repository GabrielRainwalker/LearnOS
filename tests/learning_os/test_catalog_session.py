"""6C navigation uses temporary state and never grants general v4 activation."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from learning_os.harness.session_lifecycle import _ClosureProof
from tests.learning_os.domain_integration_fixture import prepared
from learning_os.surface.catalog_session import CatalogSession, CatalogDevelopmentPermit


class CatalogSessionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-m6c-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name);self.path=self.home/'learning-os.sqlite3'
        h,self.identity=prepared(self.path);h.close()
        self.permit=CatalogDevelopmentPermit({},self.home)
        self.s=CatalogSession(self.path,self.home/'surface.sqlite3',None,self.permit)
        self.addCleanup(lambda:self.s.close())
        self.events=[];self.s.on_source_close=lambda *event:self.events.append(event)

    def select(self,logical):
        item=next(v for v in self.s.catalog()['exercises'] if v['logical_id']==logical)
        identity=self.s.catalog()['request_id']
        result=self.s.navigate(identity,'select',json.dumps({'exercise':item['id']}))
        self.assertEqual(result,{'status':'navigation_pending'})
        self.s.browser_closed(identity,'navigate',_ClosureProof(self.events[-1][2]))
        self.s.prepare_view()
        return identity

    def test_metadata_is_public_allowlist_only(self):
        items=self.s.catalog()['exercises'];self.assertEqual(len(items),2)
        for item in items:
            self.assertEqual(set(item),{'id','logical_id','subject','topic','title','source_type',
                'source_version','domain_version','activity_type','available','status','action'})
        wire=json.dumps(items)
        for private in ('source_hash','domain_hash','package_hash','statement','tolerance','mastery','capability'):
            self.assertNotIn(private,wire)

    def test_pause_resume_preserves_exact_attempt_draft_and_exposure(self):
        self.select('kiselev-p25-addition')
        self.s.operate(self.s.progress()['request_id'],'draft',json.dumps({'revision':0,'production':'A_DRAFT','values':{}}))
        before=self.s.harness.attempts('a');draft=self.s.harness.draft('a')
        self.select('ponder-item-1')
        self.assertNotIn('A_DRAFT',json.dumps(self.s.progress()))
        self.select('kiselev-p25-addition')
        self.assertTrue(self.s.harness.attempts('a')==before);self.assertTrue(self.s.harness.draft('a')==draft)
        self.assertTrue(self.s.harness.answer_exposed('a'));self.assertFalse(self.s.harness.answer_exposed('p'))

    def test_navigation_requires_private_closure_proof(self):
        item=self.s.catalog()['exercises'][0];identity=self.s.catalog()['request_id']
        self.s.navigate(identity,'select',json.dumps({'exercise':item['id']}))
        for proof in (None,{'token':self.events[-1][2]},_ClosureProof('wrong')):
            with self.assertRaises(ValueError):self.s.browser_closed(identity,'navigate',proof)
        self.assertIsNone(self.s.active_id)
        self.assertFalse(self.s.admission_open)

    def test_duplicate_and_conflicting_navigation(self):
        item=self.s.catalog()['exercises'][0];identity=self.s.catalog()['request_id'];body=json.dumps({'exercise':item['id']})
        self.s.navigate(identity,'select',body);self.s.navigate(identity,'select',body)
        self.assertEqual(len(self.events),1)
        with self.assertRaises(ValueError):self.s.navigate(identity,'pause','')
        self.s.browser_closed(identity,'navigate',_ClosureProof(self.events[-1][2]))
        self.assertEqual(self.s.navigate(identity,'select',body),{'status':'navigation_done'})

    def test_pending_learning_operation_blocks_navigation(self):
        self.select('ponder-item-1');request=self.s.progress()['request_id']
        self.s.session.journal.execute("UPDATE requests SET status='pending' WHERE id=?",(request,))
        with self.assertRaisesRegex(ValueError,'navigation_busy'):
            self.s.navigate(self.s.catalog()['request_id'],'pause','')
        self.assertTrue(self.s.admission_open)

    def test_interrupted_navigation_restarts_at_catalog_without_attempt_creation(self):
        self.select('ponder-item-1');before=self.s.harness.attempts('p')
        identity=self.s.catalog()['request_id'];self.s.navigate(identity,'pause','')
        self.s.close();self.s=CatalogSession(self.path,self.home/'surface.sqlite3',None,self.permit)
        self.assertIsNone(self.s.active_id);self.assertEqual(self.s.catalog()['notice'],'navigation_interrupted')
        self.assertTrue(self.s.harness.attempts('p')==before)
        self.assertEqual(self.s.navigation_status(identity),{'status':'interrupted'})

    def test_restart_restores_selection_without_creating_attempts(self):
        self.select('ponder-item-1');before=self.s.harness.attempts('p')
        self.s.close();self.s=CatalogSession(self.path,self.home/'surface.sqlite3',None,self.permit)
        self.assertEqual(self.s.active_id,'p');self.assertTrue(self.s.harness.attempts('p')==before)

    def test_pause_does_not_finish_session(self):
        self.select('ponder-item-1');identity=self.s.catalog()['request_id']
        self.s.navigate(identity,'pause','');self.s.browser_closed(identity,'navigate',_ClosureProof(self.events[-1][2]))
        self.assertIsNone(self.s.active_id);self.assertFalse(self.s.harness.state('p')['stopped'])

    def test_stale_or_extra_selection_fields_are_rejected(self):
        for raw in ['{}','{"exercise":"invented"}','{"exercise":{},"path":"unsafe"}',
                    '{"exercise":"x","domain":"python"}']:
            with self.assertRaises(ValueError):self.s.navigate(self.s.catalog()['request_id'],'select',raw)
        self.assertEqual(self.events,[])

    def test_revoked_source_not_available(self):
        self.s.harness._store.db.execute('UPDATE exercise_packages SET revoked=1')
        item=next(i for i in self.s.catalog()['exercises'] if i['logical_id']=='kiselev-p25-addition')
        self.assertFalse(item['available'])
        with self.assertRaises(ValueError):self.s.navigate(self.s.catalog()['request_id'],'select',json.dumps({'exercise':item['id']}))

    def test_no_request_dispatch_on_catalog_or_navigation(self):
        runtime=unittest.mock.Mock();self.s.session.runtime=runtime
        self.select('ponder-item-1');self.s.progress();self.s.catalog()
        self.assertEqual(runtime.mock_calls,[])

    def test_normal_surface_and_real_state_path_stay_refused(self):
        from learning_os.surface.session import SurfaceSession
        with self.assertRaisesRegex(ValueError,'catalog_surface_uncertified'):
            SurfaceSession(self.path,self.home/'old.db',None,complete=True)
        with self.assertRaises(ValueError):CatalogDevelopmentPermit({},Path.cwd()/'.learning-os-offline-state')

    def test_development_surface_requires_exact_owned_local_mock_runtime(self):
        from learning_os.surface.server import LocalSurface
        with self.assertRaisesRegex(RuntimeError,'owned_mock_runtime_required'):
            LocalSurface(self.s,self.permit)

    def test_ended_session_is_summary_only(self):
        self.select('ponder-item-1');self.s.operate(self.s.progress()['request_id'],'finish','')
        self.select('kiselev-p25-addition');self.select('ponder-item-1')
        self.assertTrue(self.s.progress()['stopped']);self.assertEqual(self.s.progress()['operations'],[])
        item=next(i for i in self.s.catalog()['exercises'] if i['logical_id']=='ponder-item-1')
        self.assertEqual(item['action'],'summary')

    def test_generation_lock_blocks_switch_without_waiting(self):
        import threading
        entered=threading.Event();release=threading.Event()
        def hold():
            with self.s.session.lock:entered.set();release.wait(5)
        thread=threading.Thread(target=hold);thread.start();entered.wait(5)
        try:
            with self.assertRaisesRegex(ValueError,'navigation_busy'):
                self.s.navigate(self.s.catalog()['request_id'],'pause','')
        finally:release.set();thread.join(5)

    def test_os_file_lock_must_release_before_browser_cleanup_passes(self):
        from learning_os.surface.browser_owner import BrowserOwner
        owner=object.__new__(BrowserOwner);owner.home=unittest.mock.Mock(name=str(self.home))
        owner.home.name=str(self.home);owner.cleanup_failure=None
        error=PermissionError('SYNTHETIC');error.winerror=32;error.filename=str(self.home/'BITS.tmp')
        owner.home.cleanup.side_effect=[error,None]
        with patch('learning_os.surface.process_tree.file_owners',return_value=[123]),patch('learning_os.surface.browser_owner.time.sleep'):
            owner._cleanup_home(float('inf'))
        self.assertEqual(owner.home.cleanup.call_count,2)
        owner.home.cleanup.side_effect=error
        with patch('learning_os.surface.process_tree.file_owners',return_value=[123]):
            with self.assertRaises(PermissionError):owner._cleanup_home(0)

    def test_unknown_resource_owner_cannot_be_ignored(self):
        from learning_os.surface.browser_owner import BrowserOwner
        owner=object.__new__(BrowserOwner);owner.home=unittest.mock.Mock();owner.home.name=str(self.home)
        error=PermissionError('SYNTHETIC');error.winerror=32;error.filename=str(self.home/'unknown.tmp')
        owner.home.cleanup.side_effect=error
        with patch('learning_os.surface.process_tree.file_owners',side_effect=RuntimeError('denied')):
            with self.assertRaises(PermissionError):owner._cleanup_home(float('inf'))

    def test_previous_context_must_be_dead_with_same_process_identity(self):
        from learning_os.surface.catalog_browser import verify_previous_owner
        with patch('learning_os.surface.catalog_browser.process_stamp',return_value=123):
            with self.assertRaisesRegex(RuntimeError,'still_alive'):verify_previous_owner('open',[{'pid':1,'created':123}])
            verify_previous_owner('open',[{'pid':1,'created':122}]) # reused PID is not the old owner
        with patch('learning_os.surface.catalog_browser.process_stamp',return_value=None):
            verify_previous_owner('open',[{'pid':1,'created':123}])
        for status,pids in [('opening',[]),('open',[]),('open',[{'pid':'forged','created':123}])]:
            with self.assertRaises(RuntimeError):verify_previous_owner(status,pids)

    def test_uncertain_owner_startup_cannot_be_reclassified_as_closed(self):
        self.s.owner_opening();self.s.close()
        with self.assertRaisesRegex(RuntimeError,'closure_uncertain'):
            CatalogSession(self.path,self.home/'surface.sqlite3',None,self.permit)

    def test_navigation_commit_failure_rolls_back_without_new_attempt(self):
        from unittest.mock import Mock
        item=self.s.catalog()['exercises'][0];identity=self.s.catalog()['request_id']
        self.s.navigate(identity,'select',json.dumps({'exercise':item['id']}))
        original=self.s.navigation;wrapped=Mock(wraps=original);wrapped.commit.side_effect=RuntimeError('SYNTHETIC')
        self.s.navigation=wrapped
        try:
            with self.assertRaises(RuntimeError):self.s.browser_closed(identity,'navigate',_ClosureProof(self.events[-1][2]))
        finally:self.s.navigation=original
        self.assertIsNone(self.s.active_id);self.assertEqual(self.s.navigation_status(identity),{'status':'pending'})
        self.assertEqual(self.s.harness.state('a')['hint_level'],'none')

    def test_all_sqlite_handles_close_before_temporary_directory_cleanup(self):
        from learning_os.surface.process_tree import file_owners
        self.s.close()
        self.assertEqual(file_owners(self.path),[])
        self.assertEqual(file_owners(self.home/'surface.sqlite3'),[])
