"""Read-only delivery recovery and disconnected-client regressions."""
import io
import json
import threading
import http.client
import time
import unittest
from unittest.mock import Mock
from tests.learning_os import test_session_surface as fixture


class SynchronizationTests(unittest.TestCase):
    setUp=fixture.SessionSurfaceTests.setUp
    request=fixture.SessionSurfaceTests.request
    post=fixture.SessionSurfaceTests.post
    unit_start=fixture.SessionSurfaceTests.unit_start

    def status(self,identity):
        headers={'X-Learning-OS-Session':self.surface.capability,
            'X-Learning-OS-Owned-View':self.surface.owner_token,'X-Learning-OS-Request':identity}
        return self.request('/api/session/operation',headers=headers)

    def test_issued_pending_done_are_the_only_public_fields(self):
        identity=self.session.snapshot()['request_id']
        for status in ('issued','pending','done'):
            self.session.journal.execute('UPDATE requests SET status=?,receipt=? WHERE id=?',
                (status,json.dumps({'instruction':'UNSAFE_PRIVATE_SENTINEL'}),identity))
            self.assertEqual(self.status(identity),(200,{'status':status}))

    def test_unknown_and_malformed_identities_fail_closed(self):
        for value in ('','a'*48,'x'*48,'../private','a'*16000):
            self.assertEqual(self.status(value)[0],400)

    def test_both_browser_capabilities_are_required(self):
        identity=self.session.snapshot()['request_id']
        for headers in ({'X-Learning-OS-Request':identity},
            {'X-Learning-OS-Request':identity,'X-Learning-OS-Session':self.surface.capability}):
            self.assertEqual(self.request('/api/session/operation',headers=headers)[0],403)

    def test_foreign_session_identity_is_not_visible(self):
        identity=self.session.snapshot()['request_id']
        self.session.journal.execute('UPDATE request_sessions SET session_id=? WHERE request_id=?',('foreign',identity))
        self.assertEqual(self.status(identity)[0],400)

    def test_read_does_not_create_ids_receipts_or_transitions(self):
        identity=self.session.snapshot()['request_id']
        before=list(self.session.journal.execute('SELECT * FROM requests'))
        state=self.session.harness.state(self.session.session_id)
        for _ in range(3):self.assertEqual(self.status(identity)[0],200)
        self.assertEqual(list(self.session.journal.execute('SELECT * FROM requests')),before)
        self.assertEqual(self.session.harness.state(self.session.session_id),state)

    def test_pending_probe_does_not_wait_for_generation_lock(self):
        identity=self.session.snapshot()['request_id'];result=[]
        self.session.journal.execute("UPDATE requests SET status='pending' WHERE id=?",(identity,))
        with self.session.lock:
            child=threading.Thread(target=lambda:result.append(self.status(identity)))
            child.start();child.join(2)
            alive=child.is_alive()
        child.join(6)
        self.assertFalse(alive);self.assertEqual(result,[(200,{'status':'pending'})])

    def test_probe_connection_closes_before_directory_cleanup(self):
        identity=self.session.snapshot()['request_id']
        for _ in range(20):self.session.operation_status(identity)
        from learning_os.surface.process_tree import file_owners
        self.surface.close();self.session.close()
        self.assertEqual(file_owners(self.session.journal_path),[])
        self.session.journal_path.unlink()  # Windows refuses this if a probe leaked.
        self.assertFalse(self.session.journal_path.exists())

    def test_probe_database_failure_is_fixed_error(self):
        identity=self.session.snapshot()['request_id']
        self.session.journal_path=self.root/'missing.db'
        self.assertEqual(self.status(identity),(400,{'error':'operation_unavailable'}))

    def disconnected_handler(self,*,at_headers):
        handler=object.__new__(self.surface.server.RequestHandlerClass)
        handler.send_response=Mock();handler.send_header=Mock();handler.end_headers=Mock()
        handler.wfile=Mock()
        if at_headers:handler.end_headers.side_effect=ConnectionAbortedError('UNSAFE_PRIVATE_SENTINEL')
        else:handler.wfile.write.side_effect=ConnectionResetError('UNSAFE_PRIVATE_SENTINEL')
        return handler

    def test_disconnect_at_headers_never_tries_a_second_reply(self):
        h=self.disconnected_handler(at_headers=True);h.reply(200,{'status':'saved'})
        self.assertTrue(h.close_connection);h.send_response.assert_called_once_with(200)
        h.wfile.write.assert_not_called()

    def test_disconnect_at_body_never_tries_a_second_reply(self):
        h=self.disconnected_handler(at_headers=False);h.reply(200,{'status':'saved'})
        self.assertTrue(h.close_connection);h.send_response.assert_called_once_with(200)
        self.assertEqual(h.wfile.write.call_count,1)

    def test_post_commit_survives_browser_disconnect_without_error_reply(self):
        self.unit_start();identity=self.session.snapshot()['request_id']
        raw=json.dumps({'revision':0,'production':'pending','values':{}}).encode()
        h=self.disconnected_handler(at_headers=False);h.admitted=Mock(return_value=True)
        h.path='/api/session/draft';h.headers={'Content-Length':str(len(raw)),'X-Learning-OS-Request':identity}
        h.rfile=io.BytesIO(raw);h.connection=Mock()
        h.do_POST()
        h.send_response.assert_called_once_with(200)
        self.assertEqual(self.status(identity),(200,{'status':'done'}))
        self.assertEqual(self.session.progress()['draft']['production'],'pending')

    def test_unexpected_write_defects_are_not_suppressed(self):
        h=self.disconnected_handler(at_headers=False);h.wfile.write.side_effect=ValueError('unexpected')
        with self.assertRaises(ValueError):h.reply(200,{})

    def test_fragmented_forbidden_body_delivers_refusal_without_tcp_reset(self):
        raw=json.dumps({'proof':True}).encode()
        for _ in range(5):
            connection=http.client.HTTPConnection('127.0.0.1',self.surface.server.server_port,timeout=5)
            try:
                connection.putrequest('POST','/api/session/start')
                for name,value in {'Content-Length':str(len(raw)),
                    'Origin':f'http://127.0.0.1:{self.surface.server.server_port}',
                    'X-Learning-OS-Session':self.surface.capability,
                    'X-Learning-OS-Owned-View':self.surface.owner_token,
                    'X-Learning-OS-Request':self.session.snapshot()['request_id']}.items():
                    connection.putheader(name,value)
                connection.endheaders();time.sleep(.05)
                connection.send(raw);time.sleep(.05)
                response=connection.getresponse()
                self.assertEqual(response.status,400)
                self.assertEqual(json.loads(response.read()),{'error':'operation_refused'})
            finally:connection.close()
        self.assertEqual(self.session.harness.state(self.session.session_id)['phase'],'Input')
        self.assertEqual(self.session.harness.attempts(self.session.session_id),[])
