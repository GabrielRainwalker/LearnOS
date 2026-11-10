"""Two existing exercises in one disposable Store; no browser activation."""
import json
from learning_os.harness.policy import Harness
from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.ingestion.catalog import import_document, private_view, approve, close_review
from learning_os.ingestion.pdf import extract, read_source
from learning_os.ingestion.storage import upgrade_catalog
from tests.learning_os.test_ingestion import SOURCE
from tests.learning_os.test_harness import FIXTURE

WRONG = {'production':'5 + 7 + 2 = 13', 'values':{'total_matches':'13'}}
RIGHT = {'production':'5 + 7 + 2 = 14', 'values':{'total_matches':'14'}}


def prepared(path, metadata=None, *, close_attempts=True):
    h = Harness(path)
    try:
        identity = import_document(h._store, metadata or extract(read_source(SOURCE)),
                                   b'\x89PNG\r\n\x1a\nSYNTHETIC_PREVIEW')
        private_view(h._store, identity, 'answer_page', 'review')
        approve(h._store, identity, identity)
        close_review(h._store, identity, _ClosureProof('review-to-reading'))
        h.begin_complete('p'); h.begin_imported('a', identity)
        for sid in (('p', 'a') if close_attempts else ()):
            token = h.revoke_source(sid, 'close-' + sid)
            h.start_closed(sid, 'close-' + sid, _ClosureProof(token))
        upgrade_catalog(h._store)
        return h, identity
    except BaseException:
        h.close()
        raise


def failed(h, sid):
    data = FIXTURE['initial'] if sid == 'p' else WRONG
    h.submit(sid, 'initial-' + sid, json.dumps(data))
    return data
