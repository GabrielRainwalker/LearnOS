"""Attended annotation editing and separate exact human approval, no model."""
import secrets
from learning_os.harness.contracts import strict_json
from learning_os.ingestion import grounding
from learning_os.ingestion.source_pages import verify_document
from learning_os.surface.catalog_review import CatalogReview


class GroundingEditor(CatalogReview):
    def __init__(self,database,runtime,root_package):
        super().__init__(database,runtime,root_package);self.result=None

    def snapshot(self):
        with self.lock:
            if self.revoked:raise ValueError('review_revoked')
            return {**grounding.candidates(self.harness._store,self.identity,self.request_id),
                'request_id':self.request_id,'stage':'edit'}

    progress=snapshot

    def operate(self,identity,kind,raw=''):
        with self.lock:
            if self.revoked or not secrets.compare_digest(identity,self.request_id) or kind!='prepare':
                raise ValueError('grounding_edit_refused')
            proposal=strict_json(raw)
            if type(proposal) is not dict or proposal.get('root_package')!=self.identity:
                raise ValueError('grounding_root_mismatch')
            self.result=grounding.draft(self.harness._store,proposal)
            self.revoked=True;self.done.set();return {'status':'selection_closed','hash':self.result}


class GroundingReview(CatalogReview):
    def snapshot(self):
        with self.lock:
            if self.revoked:raise ValueError('review_revoked')
            value=grounding.deliver_review(self.harness._store,self.identity,self.request_id)
            for source in {v['source_sha256'] for v in value['evidence']}:verify_document(self.harness._store,source)
            return {**value,'request_id':self.request_id,'stage':'review'}

    progress=snapshot

    def operate(self,identity,kind,raw=''):
        with self.lock:
            if self.revoked or not secrets.compare_digest(identity,self.request_id) or kind!='approve':
                raise ValueError('grounding_review_refused')
            value=strict_json(raw)
            if value!={'hash':self.identity,'anchors_reviewed':True,'lineage_reviewed':True}:
                raise ValueError('grounding_approval_binding_invalid')
            preview=grounding.review(self.harness._store,self.identity)
            for source in {v['source_sha256'] for v in preview['evidence']}:verify_document(self.harness._store,source)
            grounding.approve(self.harness._store,self.identity,self.identity,'local_owner')
            self.revoked=True;self.done.set();return {'status':'review_closed'}
