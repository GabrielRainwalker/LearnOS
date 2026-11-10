"""Public source boundary, replay recovery, and browser lifetime guard regressions."""
import http.client
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock,patch

from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.surface.browser_owner import BrowserOwner
from learning_os.surface.server import LocalSurface,_AcceptancePermit,_CertifiedPermit,_OfflineSessionPermit
from learning_os.surface.session import SurfaceSession


class NoModel:
    def run(self,*args):raise AssertionError('unexpected_model_call')


class SessionSurfaceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.session=SurfaceSession(self.root/'core.db',self.root/'surface.db',NoModel(),complete=True)
        self.addCleanup(lambda:self.session.close())
        self.surface=LocalSurface(self.session,_AcceptancePermit()).start()
        self.addCleanup(lambda:self.surface.close())

    def request(self,path,*,method='GET',headers=None,body=None):
        default={'X-Learning-OS-Session':self.surface.capability,
                 'X-Learning-OS-Owned-View':self.surface.owner_token,
                 'Origin':f'http://127.0.0.1:{self.surface.server.server_port}'}
        if headers is not None:default=headers
        conn=http.client.HTTPConnection('127.0.0.1',self.surface.server.server_port,timeout=5)
        try:
            conn.request(method,path,headers=default,body=body)
            r=conn.getresponse();return r.status,json.loads(r.read())
        finally:conn.close()

    def post(self,kind,body=None):
        headers={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token,
                 'X-Learning-OS-Request':self.session.snapshot()['request_id'],
                 'Origin':f'http://127.0.0.1:{self.surface.server.server_port}','Content-Type':'application/json'}
        return self.request('/api/session/'+kind,method='POST',headers=headers,body=body)

    def unit_start(self):
        captured=[];self.session.on_source_close=lambda *args:captured.append(args)
        self.assertEqual(self.post('start'),(200,{'status':'closure_pending'}))
        identity,kind,token=captured[0]
        self.surface.rotate_capability()
        self.session.browser_closed(identity,kind,_ClosureProof(token))

    def test_source_requires_both_session_and_owned_view_capability(self):
        self.assertEqual(self.request('/api/session/source')[0],200)
        for headers in ({},{'X-Learning-OS-Session':self.surface.capability},
                        {'X-Learning-OS-Owned-View':self.surface.owner_token}):
            self.assertEqual(self.request('/api/session/source',headers=headers)[0],403)

    def test_source_access_revoked_while_browser_proof_is_absent(self):
        pending=[];self.session.on_source_close=lambda *args:pending.append(args)
        self.post('start')
        self.assertEqual(self.request('/api/session/source')[0],403)
        self.assertEqual(self.session.harness.state(self.session.session_id)['phase'],'Input')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
        with self.assertRaises(ValueError):self.session.browser_closed(pending[0][0],'start',{'token':pending[0][2]})

    def test_old_capabilities_stay_rejected_after_verified_closure(self):
        old={'X-Learning-OS-Session':self.surface.capability,'X-Learning-OS-Owned-View':self.surface.owner_token}
        self.unit_start()
        self.assertEqual(self.request('/api/session/source',headers=old)[0],403)
        self.assertEqual(self.request('/api/session/progress',headers=old)[0],403)
        self.assertEqual(self.request('/api/session/source')[0],403)

    def test_http_cannot_supply_a_browser_closure_proof(self):
        self.assertEqual(self.post('start',json.dumps({'proof':True}))[0],400)
        self.assertEqual(self.request('/api/session/browser-closed',method='POST')[0],404)
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])

    def test_missing_owner_fails_closed_after_revocation(self):
        self.assertEqual(self.post('start')[1]['status'],'withheld')
        self.assertEqual(self.request('/api/session/source')[0],403)
        self.assertEqual(self.session.harness.state(self.session.session_id)['phase'],'Input')

    def test_wrong_origin_host_and_path_refused(self):
        for headers in ({'Host':'unsafe.invalid'}, {'Origin':'http://unsafe.invalid'}):
            self.assertEqual(self.request('/api/session/source',headers=headers)[0],403)
        self.assertEqual(self.request('/source')[0],404)
        self.assertEqual(self.request('/api/session/source?closed=false')[0],404)

    def test_draft_commit_recovered_without_model_or_new_attempt(self):
        self.unit_start()
        identity=self.session.snapshot()['request_id']
        raw={'revision':0,'production':'d = pending','values':{}}
        self.session.journal.execute("UPDATE requests SET status='pending',kind='draft',body_hash='x' WHERE id=?",(identity,))
        self.session.harness.save_draft(self.session.session_id,identity,raw)
        self.surface.close();self.session.close()
        self.session=SurfaceSession(self.root/'core.db',self.root/'surface.db',NoModel(),complete=True)
        self.surface=LocalSurface(self.session,_AcceptancePermit()).start()
        self.assertEqual(json.loads(self.session.journal.execute('SELECT receipt FROM requests WHERE id=?',(identity,)).fetchone()[0]),{'status':'saved'})
        self.assertEqual(len(self.session.harness.attempts(self.session.session_id)),1)

    def test_m4_permit_cannot_activate_any_other_runtime(self):
        for permit in (_CertifiedPermit({}),_OfflineSessionPermit({}),{'offline_passed':True}):
            with self.assertRaises(RuntimeError):LocalSurface(self.session,permit)

    def test_legacy_surface_cannot_downgrade_complete_session(self):
        with self.assertRaises(ValueError):SurfaceSession(self.root/'core.db',self.root/'surface.db',NoModel())


class BrowserOwnerGuardTests(unittest.TestCase):
    def owner(self):
        owner=BrowserOwner.__new__(BrowserOwner)
        owner.closed=False;owner.job=Mock();owner.child=Mock(returncode=0)
        owner.job.members={1:object(),2:object()};owner.job.pids.return_value=[]
        owner.send=Mock();owner.wait_event=Mock();owner._release=Mock()
        owner._dispose_hard=Mock()
        return owner

    def test_capture_alive_descendants_precedes_close_and_proof(self):
        owner=self.owner();order=[]
        owner.job.capture.side_effect=lambda:order.append('capture')
        owner.send.side_effect=lambda *_:order.append('close')
        owner.job.join.side_effect=lambda:order.append('join')
        owner._release.side_effect=lambda:order.append('release')
        proof=owner.close_verified('token')
        self.assertEqual(order,['capture','close','join','release'])
        self.assertEqual(proof.token,'token')
        self.assertEqual(owner.evidence['captured_pids'],[1,2])

    def test_nonzero_exit_or_missing_ack_never_returns_proof(self):
        for missing in (False,True):
            owner=self.owner()
            if missing:owner.wait_event.side_effect=RuntimeError('missing_ack')
            else:owner.child.returncode=1
            with self.assertRaises(RuntimeError):owner.close_verified('token')
            owner._dispose_hard.assert_called_once()
            owner._release.assert_not_called()

    def test_failed_handle_join_or_cleanup_never_returns_proof(self):
        for location in ('join','cleanup'):
            owner=self.owner()
            if location=='join':owner.job.join.side_effect=RuntimeError('handle_not_signalled')
            else:owner._release.side_effect=PermissionError('locked_resource')
            with self.assertRaises((RuntimeError,PermissionError)):owner.close_verified('token')
            owner._dispose_hard.assert_called_once()

    def test_cleanup_cannot_mask_primary_closure_error(self):
        owner=self.owner();owner.wait_event.side_effect=RuntimeError('missing_ack')
        owner._dispose_hard.side_effect=PermissionError('locked_resource')
        with self.assertRaises(ExceptionGroup) as error:owner.close_verified('token')
        self.assertEqual([type(e) for e in error.exception.exceptions],[RuntimeError,PermissionError])

