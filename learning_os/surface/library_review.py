"""Private source selection and human review; neither can start an attempt.

Only the trusted desktop supervisor constructs these actors. All source-bearing
views live in owned disposable Edge contexts, never native text widgets.
"""
import base64
import secrets

from learning_os.harness.contracts import strict_json
from learning_os.ingestion import library,source_pages
from learning_os.domains.extended_packs import build_pack
from learning_os.surface.catalog_review import CatalogReview


class SourceIntake(CatalogReview):
    intake_mode=True

    def __init__(self,database,runtime,page):
        super().__init__(database,runtime,'pending')
        try:self.reference=source_pages.register_page(self.harness._store,page)
        except BaseException:self.close();raise
        self.result=None

    def snapshot(self):
        with self.lock:
            if self.revoked:raise ValueError('review_revoked')
            value=source_pages.view_page(self.harness._store,self.reference,'intake:'+self.request_id)
            return {'text':value['text'],'page':self.reference,'request_id':self.request_id,
                'warning':'Esta página pode conter respostas. A exposição foi registrada antes da entrega. '
                'A seleção não aprova o material nem inicia uma tentativa.'}

    progress=snapshot

    def operate(self,identity,kind,raw=''):
        with self.lock:
            if self.revoked or not secrets.compare_digest(identity,self.request_id) or kind!='prepare':
                raise ValueError('intake_refused')
            value=strict_json(raw)
            if type(value) is not dict or set(value)!={'page','spans','domain_spec','translation','printed_page','version','translation_version'}:
                raise ValueError('intake_fields_invalid')
            if value['page']!=self.reference:raise ValueError('intake_page_binding_invalid')
            build_pack(value['domain_spec'])
            ranges=value['spans']
            if type(ranges) is not dict or set(ranges)!={'statement','reading','solutions'}:
                raise ValueError('intake_ranges_invalid')
            for role in ('reading','solutions'):
                if type(ranges[role]) is not list or len(ranges[role])>4:raise ValueError('intake_ranges_invalid')
            original=source_pages.page_record(self.harness._store,self.reference)
            for pair in [ranges['statement'],*ranges['reading'],*ranges['solutions']]:
                if (type(pair) is not list or len(pair)!=2 or any(type(n) is not int for n in pair)
                        or not 0<=pair[0]<pair[1]<=len(original['text'])):raise ValueError('intake_ranges_invalid')
            # Full-page delivery is required before selection. A fabricated
            # POST without that read cannot bypass conservative exposure.
            source_pages.view_page(self.harness._store,self.reference,'intake:'+self.request_id)
            def span(kind,pair):return source_pages.register_span(self.harness._store,self.reference,kind,*pair)
            refs={'statement':span('statement',ranges['statement']),
                  'reading':[span('reading',p) for p in ranges['reading']],
                  'solutions':[span('solution',p) for p in ranges['solutions']]}
            key=library.draft_exercise(self.harness._store,refs,value['domain_spec'],value['translation'],
                value['printed_page'],version=value['version'],translation_version=value['translation_version'])
            self.result=key;self.revoked=True;self.done.set()
            return {'status':'selection_closed','package_hash':key}


class LibraryReview(CatalogReview):
    def snapshot(self):
        with self.lock:
            if self.revoked:raise ValueError('review_revoked')
            value=library.review_view(self.harness._store,self.identity)
            for span in [value['locator'],*[r['locator'] for r in value['readings']]]:
                package=library.library_package(self.harness._store,self.identity,approved=False)
                source_pages.require_page_admin(self.harness._store,package['source_hash'],span['pdf_page'])
            source_pages.verify_document(self.harness._store,
                library.library_package(self.harness._store,self.identity,approved=False)['source_hash'])
            pack=build_pack(value['domain'])
            locator={**value['locator'],'printed_page':value['printed_page'] or 'não confirmada'}
            return {**value,'statement':value['original'],'locator':locator,'request_id':self.request_id,
                'translation_label':'Tradução pt-BR derivada — não é o original; versão '+str(value['translation_version']),
                'domain_review':{'domain':pack.domain_id,'version':pack.version,'public_parameters':pack.public_parameters(),
                    'code_sha256':pack.contract_hash,'verification_scope':pack.descriptor()['verification_scope'],
                    'learner_code_execution':False,'hint_levels':['H1']},
                'solution_available':bool(library.library_package(self.harness._store,self.identity,approved=False)['spans']['solutions'])}

    progress=snapshot

    def operate(self,identity,kind,raw=''):
        with self.lock:
            if self.revoked or not secrets.compare_digest(identity,self.request_id):raise ValueError('review_refused')
            package=library.library_package(self.harness._store,self.identity,approved=False)
            for page in package['pages']:
                source_pages.require_page_admin(self.harness._store,package['source_hash'],page['reference']['pdf_page'])
            if kind in ('answer_page','worked_solution') and not raw:
                value=library.private_view(self.harness._store,self.identity,kind,identity)
                self.request_id=secrets.token_hex(24)
                return {'kind':kind,'value':base64.b64encode(value).decode() if isinstance(value,bytes) else value}
            if kind=='approve':
                value=strict_json(raw)
                if value!={'package_hash':self.identity,'translation_reviewed':True,'parameters_reviewed':True}:
                    raise ValueError('review_binding_mismatch')
                source_pages.verify_document(self.harness._store,
                    library.library_package(self.harness._store,self.identity,approved=False)['source_hash'])
                library.approve_exercise(self.harness._store,self.identity,self.identity,'local_owner')
                self.revoked=True;self.done.set()
                return {'status':'review_closed'}
            raise ValueError('review_refused')
