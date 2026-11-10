"""Private annotation actors use exact binding and never authorize a session."""
import json
import unittest
from unittest.mock import Mock
from tests.learning_os import test_reviewed_grounding as fixture
from learning_os.surface.grounding_review import GroundingEditor,GroundingReview
from learning_os.surface.server import LocalSurface,_AcceptancePermit,_OfflineSessionPermit
from learning_os.ingestion import grounding


class GroundingReviewTests(unittest.TestCase):
    setUpClass=classmethod(fixture.ReviewedGroundingTests.setUpClass.__func__)
    setUp=fixture.ReviewedGroundingTests.setUp
    proposal=fixture.ReviewedGroundingTests.proposal

    def actor(self,cls,identity):
        value=cls(self.root/'learning-os.sqlite3',Mock(),identity);self.addCleanup(value.close);return value

    def test_editor_only_prepares_exact_root_and_cannot_approve(self):
        editor=self.actor(GroundingEditor,self.keys[0]);view=editor.snapshot()
        self.assertNotIn('PRIVATE SOLUTION',json.dumps(view));self.assertEqual(len(view['candidates']),4)
        with self.assertRaises(ValueError):editor.operate(editor.request_id,'approve',json.dumps(self.proposal()))
        with self.assertRaises(ValueError):editor.operate(editor.request_id,'prepare',json.dumps({**self.proposal(),'root_package':self.keys[1]}))
        with self.assertRaises(ValueError):editor.operate('stale','prepare',json.dumps(self.proposal()))
        editor.operate(editor.request_id,'prepare',json.dumps(self.proposal()))
        with self.assertRaises(ValueError):editor.snapshot()
        self.assertTrue(editor.revoked);self.assertEqual(grounding.reading(self.h._store,self.keys[0]),[])
        self.assertEqual(self.h._store.db.execute('SELECT count(*) FROM grounding_approvals').fetchone()[0],0)

    def test_review_approval_cannot_substitute_for_verified_context_destruction(self):
        key=grounding.draft(self.h._store,self.proposal());review=self.actor(GroundingReview,key)
        self.assertEqual(review.snapshot()['assessment']['support_status'],'common')
        for body in ({'hash':key,'anchors_reviewed':True},
            {'hash':key,'anchors_reviewed':True,'lineage_reviewed':True,'mastery':True}):
            with self.assertRaises(ValueError):review.operate(review.request_id,'approve',json.dumps(body))
        review.operate(review.request_id,'approve',json.dumps({'hash':key,'anchors_reviewed':True,'lineage_reviewed':True}))
        with self.assertRaises(ValueError):review.operate(review.request_id,'approve','{}')
        self.assertTrue(review.revoked);self.assertEqual(grounding.reading(self.h._store,self.keys[0]),[])
        self.assertEqual(self.h.attempts('motion-0'),[]);self.assertEqual(self.h.state('motion-0')['slots'],{})

    def test_private_surface_requires_exact_actor_and_owned_runtime(self):
        editor=self.actor(GroundingEditor,self.keys[0])
        with self.assertRaises(RuntimeError):LocalSurface(editor,_OfflineSessionPermit({}))
        surface=LocalSurface(editor,_AcceptancePermit());self.addCleanup(surface.server.server_close)
        self.assertIn(b'grounding-claim',surface.page);self.assertNotIn(b'PRIVATE SOLUTION',surface.page)
        class Forged(GroundingEditor):pass
        fake=object.__new__(Forged);fake.__dict__.update(editor.__dict__)
        with self.assertRaises(RuntimeError):LocalSurface(fake,_AcceptancePermit())


if __name__=='__main__':unittest.main()
