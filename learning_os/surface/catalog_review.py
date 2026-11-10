"""Owned, explicitly private review UI. Approval cannot start a learner attempt."""
import base64
import json
import secrets
import threading
from learning_os.harness.policy import Harness
from learning_os.ingestion import catalog


class CatalogReview:
    complete=True
    review_mode=True

    def __init__(self,database,runtime,identity):
        self.harness=Harness(database)
        self.runtime=runtime
        self.identity=identity
        self.lock=threading.RLock()
        self.revoked=False
        self.done=threading.Event()
        self.request_id=secrets.token_hex(24)

    def close(self): self.harness.close()

    def snapshot(self):
        with self.lock:
            if self.revoked: raise ValueError('review_revoked')
            catalog.expose(self.harness._store,self.identity,'statement','review-statement:'+self.identity)
            return {**catalog.review(self.harness._store,self.identity),'package_hash':self.identity,
                'request_id':self.request_id,'target':'Revisão local privada · exemplo de adição',
                'warning':'A página original contém a resposta. Abrir a página ou a resolução registra exposição persistente antes da entrega.'}

    progress=snapshot

    def operate(self,identity,kind,raw=''):
        with self.lock:
            if self.revoked or not secrets.compare_digest(identity,self.request_id): raise ValueError('review_refused')
            if kind in ('answer_page','worked_solution') and not raw:
                value=catalog.private_view(self.harness._store,self.identity,kind,identity)
                self.request_id=secrets.token_hex(24)
                return {'kind':kind,'value':base64.b64encode(value).decode() if isinstance(value,bytes) else value}
            if kind=='approve':
                value=json.loads(raw)
                if value!={'package_hash':self.identity,'translation_reviewed':True,'parameters_reviewed':True}:
                    raise ValueError('review_binding_mismatch')
                catalog.approve(self.harness._store,self.identity,value['package_hash'])
                self.revoked=True
                self.done.set()
                return {'status':'review_closed'}
            raise ValueError('review_refused')
