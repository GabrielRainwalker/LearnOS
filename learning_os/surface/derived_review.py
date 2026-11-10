"""Human approval of a public derived question; no solution or model route."""
import secrets
from learning_os.harness.contracts import strict_json
from learning_os.ingestion import library
from learning_os.ingestion.source_pages import verify_document,require_page_admin
from learning_os.ingestion.grounding import require_admin_reading
from learning_os.surface.catalog_review import CatalogReview


class DerivedReview(CatalogReview):
    def snapshot(self):
        with self.lock:
            if self.revoked:raise ValueError('review_revoked')
            value=library.library_package(self.harness._store,self.identity,approved=False)
            if value['schema']!='reviewed-derived-practice-v1':raise ValueError('derived_review_required')
            parent=value['derivation']['parent_package'];require_admin_reading(self.harness._store,parent)
            for page in value['pages']:require_page_admin(self.harness._store,value['source_hash'],page['reference']['pdf_page'])
            verify_document(self.harness._store,value['source_hash'])
            from learning_os.ingestion.catalog import expose
            expose(self.harness._store,parent,'statement','derived-reference:'+self.request_id)
            return {**library.review_view(self.harness._store,self.identity),'request_id':self.request_id,
                'derived_statement':value['derivation']['statement'],'reference_package':parent,
                'generator_sha256':value['derivation']['generator_sha256'],
                'warning':'Prática nova gerada por regra; não é uma citação do PDF. '
                    'Nenhuma resposta foi mostrada. Conferir os parâmetros não concede maestria nem apaga exposições anteriores.'}

    progress=snapshot

    def operate(self,identity,kind,raw=''):
        with self.lock:
            if self.revoked or not secrets.compare_digest(identity,self.request_id) or kind!='approve':
                raise ValueError('derived_review_refused')
            value=strict_json(raw)
            if value!={'package_hash':self.identity,'reference_reviewed':True,'generated_parameters_reviewed':True}:
                raise ValueError('derived_review_binding_invalid')
            self.snapshot() # Revalidate current references/exposure before approval.
            library.approve_exercise(self.harness._store,self.identity,self.identity,'local_owner')
            self.revoked=True;self.done.set();return {'status':'review_closed'}
