"""Explicit synthetic finance/HTTPS fixtures for isolated attended offline UAT."""
import hashlib
import json
from learning_os.surface.m7_accounting import HistorySet,test_root
from learning_os.surface.m7_pricing import digest
from learning_os.surface.usage import UsageLedger


def synthetic_history(root,now):
    test_root(root);root.mkdir();review=[]
    for i,name in enumerate(('surface.sqlite3','second.sqlite3','third.sqlite3')):
        path=root/name;ledger=UsageLedger(path)
        try:
            table=('smoke_authority','second_authority','third_authority')[i]
            ledger.db.execute('CREATE TABLE '+table+'(id TEXT,status TEXT,reservation TEXT)')
            status='unresolved' if i==0 else 'settled';identity='SYNTHETIC-history-'+str(i)
            ledger.db.execute('INSERT INTO kimi_reservations(id,session_id,request_id,generation,day,created,dispatched,status,body_bytes,reserved_micro_usd,cost_micro_usd) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                (identity,'SYNTHETIC','SYNTHETIC-request-'+str(i),1,'2026-10-01',now-1000,now-1000,status,2405,44070,None if i==0 else (6378,6543)[i-1]))
            ledger.db.execute('INSERT INTO '+table+' VALUES(?,?,?)',('SYNTHETIC-grant-'+str(i),'consumed',identity))
        finally:ledger.close()
        review.append({'file':name,'sha256':hashlib.sha256(path.read_bytes()).hexdigest(),
            'authority':[{'id':'SYNTHETIC-grant-'+str(i),'status':'consumed','reservation':identity}],
            'reservations':[{'id':identity,'status':status}]})
    return HistorySet(root,{'journals':review})


def synthetic_pricing(now):
    p={'version':'SYNTHETIC-UAT-NOT-REAL-PRICING','model':'kimi-k3','endpoint':'https://api.moonshot.ai/v1/chat/completions',
        'currency':'USD','retrieved_at':int(now),'expires_at':int(now)+86400,'input_usd_per_million':'3',
        'output_usd_per_million':'15','cache_read_usd_per_million':'0.30','cache_write_usd_per_million':{'5m':'3','1h':'6'},
        'tax_treatment':'excluded','billing_granularity':'SYNTHETIC per-token','provider_rounding':'SYNTHETIC exact',
        'tax_bound':'0.00','reasoning_accounting':'included_in_completion_tokens','write_accounting':'additive_conservative',
        'source_snapshots':{'synthetic-local-mock':'a'*64},'review':None}
    p['review']={'reviewer':'SYNTHETIC OFFLINE ONLY','snapshot_sha256':digest({k:v for k,v in p.items() if k!='review'}),'reviewed_at':int(now)}
    return p


def h1_response(peer,body):
    response=peer.valid_response(body);message=response['choices'][0]['message'];message['content']=None
    message['tool_calls'][0]['function']['arguments']=json.dumps({'instruction_id':'crystallography_v1@1/hint:H1','diagnosis':'sem_execucao'})
    response['usage'].update(completion_tokens=291,total_tokens=891,completion_tokens_details={'reasoning_tokens':13})
    return 200,response
