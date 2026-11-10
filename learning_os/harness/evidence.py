"""Two authorized verbatim spans; no extraction pipeline or course-authority claim."""
import hashlib
import json
from pathlib import Path

PROJECT = Path(__file__).resolve().parents[2]
MANIFEST = PROJECT/'docs/fixtures/ponder-reading.json'
SOURCE_SHA = 'fec45c0a235b012e8836a4079fea9900b6fc21aaae8b77b10e7b8e33e0e442b9'
APPROVED = {'version': 1, 'source': 'p_pdf_plan/ponder_test.txt', 'source_sha256': SOURCE_SHA,
    'label': 'Trecho de regressão Ponder; não é autoridade de curso', 'role': 'exercise',
    'lineage': 'unknown', 'support_status': 'single_source',
    'spans': [{'id':'ponder-bragg-formula','start':134,'end':146},
              {'id':'ponder-cubic-formula','start':159,'end':179}]}


def encoded(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)


def load_package(*, source=None, manifest=None):
    try:
        data = json.loads(Path(manifest or MANIFEST).read_text(encoding='utf-8'))
        if encoded(data) != encoded(APPROVED): raise ValueError('source_not_authorized')
        raw = Path(source or PROJECT/data['source']).read_bytes()
        if hashlib.sha256(raw).hexdigest() != SOURCE_SHA: raise ValueError('source_not_authorized')
        text = raw.decode('utf-8')
    except (OSError, UnicodeError, ValueError, TypeError) as error:
        raise ValueError('source_not_authorized') from None
    identity = hashlib.sha256(encoded(data).encode()).hexdigest()
    evidence = [{'id':s['id'], 'source_id':'ponder-transcript',
                 'locator':{'encoding':'UTF-8','unit':'unicode_characters','start':s['start'],'end':s['end']},
                 'verbatim':text[s['start']:s['end']], 'modality':'equation',
                 'confidence':'high','method':'manual'} for s in data['spans']]
    return {'package_hash':identity,
            'source':{'id':'ponder-transcript','hash':SOURCE_SHA,'label':data['label'],
                      'role':data['role'],'lineage':data['lineage']},
            'evidence':evidence, 'support_status':'single_source',
            'claims':[{'id':e['id']+'-claim','normalized_text':e['verbatim'],
                       'support_status':'single_source'} for e in evidence],
            'links':[{'claim_id':e['id']+'-claim','evidence_id':e['id'],
                      'anchor':e['verbatim'],'equivalence':'unverified'} for e in evidence]}
