"""Synthetic financial review, never approval of the actual current price card."""
import hashlib
import json
from pathlib import Path

NOW=1792742400


def policy_data():
    data={'version':'synthetic-7b-1','model':'kimi-k3',
        'endpoint':'https://api.moonshot.ai/v1/chat/completions','currency':'USD',
        'retrieved_at':NOW,'expires_at':NOW+86400,
        'input_usd_per_million':'3.00','output_usd_per_million':'15.00',
        'cache_read_usd_per_million':'0.30','cache_write_usd_per_million':{'5m':'3.00','1h':'6.00'},
        'tax_treatment':'excluded','billing_granularity':'synthetic-per-token-no-minimum',
        'provider_rounding':'synthetic-exact','tax_bound':'0.00',
        'reasoning_accounting':'included_in_completion_tokens','write_accounting':'additive_conservative',
        'source_snapshots':{'synthetic-local-evidence':'a'*64},'review':None}
    digest=hashlib.sha256(json.dumps({k:v for k,v in data.items() if k!='review'},sort_keys=True).encode()).hexdigest()
    data['review']={'reviewer':'SYNTHETIC HUMAN REVIEW','snapshot_sha256':digest,'reviewed_at':NOW}
    return data


def synthetic_history(home,*,unresolved=False):
    from learning_os.surface.usage import UsageLedger
    from learning_os.surface.m7_accounting import HistorySet,file_hash
    home=Path(home);home.mkdir(parents=True,exist_ok=True);evidence=[]
    for i,name in enumerate(('surface.sqlite3','second.sqlite3','third.sqlite3')):
        path=home/name;ledger=UsageLedger(path,clock=lambda:NOW-1000)
        try:
            table=('smoke_authority','second_authority','third_authority')[i]
            ledger.db.execute('CREATE TABLE '+table+'(id TEXT,status TEXT,reservation TEXT)')
            status='unresolved' if unresolved and i==0 else 'settled'
            ledger.db.execute('INSERT INTO kimi_reservations(id,session_id,request_id,generation,day,created,dispatched,status,body_bytes,reserved_micro_usd,cost_micro_usd) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                ('history-'+str(i),'old-session','old-'+str(i),1,'2026-10-01',NOW-1000,NOW-1000,status,2405,44070,None if status=='unresolved' else 6378+i))
            ledger.db.execute('INSERT INTO '+table+' VALUES(?,?,?)',('grant-'+str(i),'consumed','history-'+str(i)))
        finally:ledger.close()
        evidence.append({'file':name,'sha256':file_hash(path),
            'authority':[{'id':'grant-'+str(i),'status':'consumed','reservation':'history-'+str(i)}],
            'reservations':[{'id':'history-'+str(i),'status':status}]})
    return HistorySet(home,{'journals':evidence})


def call_binding(policy):
    from learning_os.surface.projection import PIN
    return {'session_id':'synthetic-session','exercise_id':'synthetic-Ponder','source_version':'s'*64,
        'domain_id':'crystallography_v1','domain_version':1,'request_state':'r'*64,'request_id':'request-one',
        'wire_sha256':'a'*64,'wire_bytes':2446,'instruction_id':'crystallography_v1@1/hint:H2',
        'model':'kimi-k3','endpoint':'https://api.moonshot.ai/v1/chat/completions',
        'pricing_snapshot':policy.identity,'fingerprints':{'hermes_commit':PIN,'application':'a'*64,
            'hermes_code':'b'*64,'dependencies':'c'*64,'runtime_configuration':'d'*64},
        'financial_evidence_sha256':'e'*64,'reserved_micro_usd':policy.estimate(2446,NOW),
        'expires_at':NOW+300,'cache_ttl':'5m'}


def ponder(path):
    from learning_os.harness.policy import Harness
    from learning_os.harness.session_lifecycle import _ClosureProof
    from learning_os.ingestion.storage import upgrade,upgrade_catalog
    from tests.learning_os.test_harness import FIXTURE
    h=Harness(path);h.begin_complete('p');upgrade(h._store)
    token=h.revoke_source('p','close');h.start_closed('p','close',_ClosureProof(token));upgrade_catalog(h._store)
    h.submit('p','initial',json.dumps(FIXTURE['initial']))
    return h
