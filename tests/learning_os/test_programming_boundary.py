"""Learner code stays inert data; no programming pack, route, tool or credit."""
import http.client
import json
from pathlib import Path
import tempfile
import unittest

from learning_os.domains.registry import get_pack,registered_packs
from learning_os.harness.contracts import ContractError
from learning_os.surface.instruction_selection import resolve
from learning_os.surface.projection import build_request
from tests.learning_os.domain_integration_fixture import prepared


class ProgrammingBoundaryTests(unittest.TestCase):
    def test_no_programming_package_can_be_discovered_or_loaded(self):
        self.assertEqual(len(registered_packs()),2)
        for name in ('python','programming_v1','__import__("os")','module.py','../python'):
            with self.assertRaises(ContractError):get_pack(name,1)

    def test_code_and_execution_fields_do_not_match_submission_contracts(self):
        for pack in registered_packs():
            for field in ('code','module','path','tests','execute','command','mastery'):
                with self.subTest(domain=pack.domain_id,field=field),self.assertRaises(ValueError):
                    pack.parse_submission(json.dumps({'production':'pending','values':{},field:'UNTRUSTED'}))

    def test_learner_text_is_not_executed_while_saving_and_restarting(self):
        with tempfile.TemporaryDirectory() as root:
            home=Path(root);marker=home/'must-not-exist';database=home/'core.db'
            payload='from pathlib import Path; Path('+repr(str(marker))+').write_text("EXECUTED")'
            h,_=prepared(database)
            try:
                for sid in ('a','p'):
                    h.save_draft(sid,'draft-'+sid,{'revision':0,'production':payload,'values':{}})
                from learning_os.harness.policy import Harness
                h.close();h=Harness(database)
                for sid in ('a','p'):
                    self.assertEqual(h.draft(sid)['production'],payload)
                    self.assertEqual(h.state(sid)['slots'],{})
                self.assertFalse(marker.exists())
            finally:h.close()

    def test_code_like_production_does_not_create_execution_tools_or_mastery(self):
        with tempfile.TemporaryDirectory() as root:
            h,_=prepared(Path(root)/'core.db')
            try:
                payload='__import__("os").system("UNTRUSTED_SENTINEL")'
                for sid in ('a','p'):
                    result=h.submit(sid,'code-'+sid,json.dumps({'production':payload,'values':{}}))
                    self.assertEqual(result['status'],'incomplete')
                    request=build_request(h,sid,learner_production=payload)
                    self.assertEqual(len(request['tools']),1)
                    self.assertNotIn(payload,request['messages'][0]['content'])
                    self.assertEqual(h.state(sid)['slots'],{})
                    for identity in ('execute','run_code','hint:H5','reveal'):
                        with self.assertRaises(ValueError):resolve({'instruction_id':identity,'diagnosis':'none'},request)
            finally:h.close()

    def test_no_http_code_execution_or_module_routes(self):
        from learning_os.surface.session import SurfaceSession
        from learning_os.surface.server import LocalSurface,_AcceptancePermit
        from tests.learning_os.test_surface import NoRuntime
        with tempfile.TemporaryDirectory() as root:
            home=Path(root);session=SurfaceSession(home/'core.db',home/'surface.db',NoRuntime())
            surface=LocalSurface(session,_AcceptancePermit()).start()
            try:
                for path in ('/api/execute','/api/run','/api/session/code','/api/catalog/register'):
                    conn=http.client.HTTPConnection('127.0.0.1',surface.server.server_port,timeout=5)
                    try:
                        conn.request('POST',path,body='UNTRUSTED_SENTINEL',headers={
                            'Origin':surface.url.split('/#')[0],'X-Learning-OS-Session':surface.capability})
                        reply=conn.getresponse();body=reply.read()
                        self.assertEqual(reply.status,404);self.assertNotIn(b'UNTRUSTED_SENTINEL',body)
                    finally:conn.close()
                self.assertEqual(session.harness.attempts(session.session_id),[])
            finally:surface.close();session.close()

