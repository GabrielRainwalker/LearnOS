"""Durable proposal ledger, anchored to ALL historical journals. No real grants.

The existing reservation table/schema is reused. M7 pricing is applied only to
new records. Synthetic ticket consumption is confined to named TEMP fixtures;
there is deliberately no production approval, credential or dispatch operation.
"""
import hashlib
import json
import sqlite3
import tempfile
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
from learning_os.surface.projection import PROJECT
from learning_os.surface.usage import UsageLedger
from learning_os.surface.m7_pricing import FinanceError,PricingPolicy,digest,ENDPOINT

DURABLE_ROOT=PROJECT/'.learning-os-m7-accounting'
CONFIRM_OFFLINE='APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST'
BINDING_FIELDS=frozenset({'session_id','exercise_id','source_version','domain_id','domain_version',
    'request_state','request_id','wire_sha256','wire_bytes','instruction_id','model','endpoint',
    'pricing_snapshot','fingerprints','financial_evidence_sha256','reserved_micro_usd','expires_at','cache_ttl'})
SCHEMA='''
CREATE TABLE m7_metadata(id TEXT PRIMARY KEY,history_sha256 TEXT NOT NULL);
CREATE TABLE m7_proposals(ticket TEXT PRIMARY KEY,request_id TEXT UNIQUE NOT NULL,
 binding TEXT NOT NULL,binding_hash TEXT NOT NULL,status TEXT NOT NULL,created REAL NOT NULL,
 expires REAL NOT NULL,reservation TEXT UNIQUE);
CREATE TABLE m7_prices(id TEXT PRIMARY KEY,body TEXT NOT NULL);
CREATE TABLE m7_audit(sequence INTEGER PRIMARY KEY AUTOINCREMENT,ticket TEXT NOT NULL,
 phase TEXT NOT NULL,at REAL NOT NULL);
CREATE TRIGGER m7_audit_no_update BEFORE UPDATE ON m7_audit BEGIN SELECT RAISE(ABORT,'immutable_audit'); END;
CREATE TRIGGER m7_audit_no_delete BEFORE DELETE ON m7_audit BEGIN SELECT RAISE(ABORT,'immutable_audit'); END;
CREATE TRIGGER m7_prices_no_update BEFORE UPDATE ON m7_prices BEGIN SELECT RAISE(ABORT,'immutable_price'); END;
CREATE TRIGGER m7_prices_no_delete BEFORE DELETE ON m7_prices BEGIN SELECT RAISE(ABORT,'immutable_price'); END;
CREATE TRIGGER m7_proposal_no_delete BEFORE DELETE ON m7_proposals BEGIN SELECT RAISE(ABORT,'immutable_proposal'); END;
CREATE TRIGGER m7_proposal_identity BEFORE UPDATE ON m7_proposals
 WHEN NEW.ticket!=OLD.ticket OR NEW.request_id!=OLD.request_id OR NEW.binding!=OLD.binding
 OR NEW.binding_hash!=OLD.binding_hash OR NEW.created!=OLD.created OR NEW.expires!=OLD.expires
 BEGIN SELECT RAISE(ABORT,'immutable_proposal_identity'); END;
'''


def file_hash(path):return hashlib.sha256(path.read_bytes()).hexdigest()


class HistorySet:
    """Read-only verification; no migration/repricing/reconciliation of legacy DBs."""
    def __init__(self,root,review):
        self.review=json.loads(json.dumps(review))
        if [r['file'] for r in review['journals']]!=['surface.sqlite3','second.sqlite3','third.sqlite3']:
            raise FinanceError('historical_integrity_failed')
        self.paths=tuple(Path(root).absolute()/row['file'] for row in review['journals'])
        if any(any(part.lower() in ('profiles','.hermes') for part in p.parts) for p in self.paths):
            raise FinanceError('historical_integrity_failed')
        if len(self.paths)!=3 or len(set(self.paths))!=3:raise FinanceError('historical_integrity_failed')
        self.hashes=tuple(row['sha256'] for row in review['journals'])
        self.verify();records=[];cooldowns={}
        from learning_os.surface.second_authorization import validate_accounting
        for index,(path,evidence) in enumerate(zip(self.paths,review['journals'])):
            db=sqlite3.connect(path.as_uri()+'?mode=ro&immutable=1',uri=True)
            db.row_factory=sqlite3.Row
            try:
                table=('smoke_authority','second_authority','third_authority')[index]
                authorities=[dict(r) for r in db.execute('SELECT id,status,reservation FROM '+table)]
                rows=[dict(r) for r in db.execute('SELECT * FROM kimi_reservations')]
                control=dict(db.execute('SELECT name,value FROM kimi_control'))
                if authorities!=evidence['authority'] or len(rows)!=len(evidence['reservations']):
                    raise FinanceError('historical_integrity_failed')
                for row,expected in zip(rows,evidence['reservations']):
                    if any(row.get(k)!=v for k,v in expected.items()):raise FinanceError('historical_integrity_failed')
                validate_accounting(rows,control)
                records+=rows
                cooldowns={k:max(cooldowns.get(k,0),control.get(k,0)) for k in cooldowns.keys()|control.keys()}
            except (sqlite3.Error,ValueError) as error:
                raise FinanceError('historical_integrity_failed') from None
            finally:db.close()
        self.verify()
        if len({r['id'] for r in records})!=len(records) or len({r['request_id'] for r in records})!=len(records):
            raise FinanceError('historical_integrity_failed')
        self._rows=json.dumps(records,sort_keys=True);self.control=cooldowns
        self.identity=digest({'hashes':self.hashes,'records':records,'control':cooldowns})

    @property
    def rows(self):return json.loads(self._rows)

    def verify(self):
        for path,expected in zip(self.paths,self.hashes):
            if (path.resolve()!=path or any(Path(str(path)+suffix).exists() for suffix in ('-wal','-shm','-journal'))
                    or not path.is_file() or file_hash(path)!=expected):raise FinanceError('historical_integrity_failed')


def historical_set():
    from learning_os.surface.instruction_certification import historical_integrity
    historical_integrity()
    review=json.loads((PROJECT/'docs/setup/learning-os-instruction-selection-evidence.json').read_text())
    # Hashes and prior records are immutable checked evidence, not user inputs.
    from learning_os.surface.second_authorization import HISTORICAL_SHA
    from learning_os.surface.third_authorization import SECOND_SHA
    if [r['sha256'] for r in review['journals']]!=[HISTORICAL_SHA,SECOND_SHA,
            '1b4905d5a8c61652e99bf09a798547e5aeca2f1ef6e6b1ce8149ab79ffcea29b']:
        raise FinanceError('historical_integrity_failed')
    return HistorySet(PROJECT/'.learning-os-gate-b',review)


def schema_hash(db):
    return digest([tuple(r) for r in db.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")])


def state_hash(db):
    return digest({table:[tuple(r) for r in db.execute('SELECT * FROM '+table+' ORDER BY rowid')]
        for table in ('m7_metadata','m7_proposals','m7_prices','m7_audit','kimi_reservations','kimi_control')})


def test_root(root):
    root=Path(root).absolute()
    if (root.resolve()!=root or not root.is_relative_to(Path(tempfile.gettempdir()).resolve())
            or not any(part.startswith('learning-os-7b-') for part in root.parts)):
        raise FinanceError('synthetic_only')
    return root


class Milestone7Accounting:
    def __init__(self):raise FinanceError('use_fixed_durable_or_private_test_factory')

    @classmethod
    def open_durable(cls):return cls._open(DURABLE_ROOT,historical_set(),time.time,False)

    @classmethod
    def initialize_durable(cls,confirmation):
        if confirmation!='CREATE M7 PROPOSAL STORE; NO REAL AUTHORIZATION':raise FinanceError('explicit_initialization_required')
        return cls._create(DURABLE_ROOT,historical_set(),time.time,False)

    @classmethod
    def _create_test(cls,root,history,clock):
        test_root(root)
        if any(not p.is_relative_to(Path(tempfile.gettempdir()).resolve()) for p in history.paths):raise FinanceError('synthetic_only')
        return cls._create(root,history,clock,True)

    @classmethod
    def _open_test(cls,root,history,clock):return cls._open(test_root(root),history,clock,True)

    @classmethod
    def _create(cls,root,history,clock,offline):
        root=Path(root).absolute();anchor=root.with_name(root.name+'.identity.json')
        history.verify()
        if root.exists() or anchor.exists():raise FinanceError('accounting_already_initialized_or_partial')
        root.mkdir();path=root/'accounting.sqlite3'
        # Keep the old reservation schema; never attach or copy legacy rows.
        ledger=UsageLedger(path)
        identity=uuid.uuid4().hex
        try:
            ledger.db.executescript('BEGIN IMMEDIATE;'+SCHEMA)
            ledger.db.execute('INSERT INTO m7_metadata VALUES(?,?)',(identity,history.identity))
            ledger.db.execute('COMMIT')
            seal={'ledger_id':identity,'history_sha256':history.identity,'file_id':path.stat().st_ino,
                'schema_sha256':schema_hash(ledger.db),'state_sha256':state_hash(ledger.db),'checkpoint_sequence':0}
            with anchor.open('x',encoding='utf-8') as stream:
                json.dump(seal,stream,sort_keys=True);stream.flush()
                import os
                os.fsync(stream.fileno())
        finally:ledger.close()
        return cls._open(root,history,clock,offline)

    @classmethod
    def _open(cls,root,history,clock,offline,*,recover=True):
        obj=object.__new__(cls);obj.root=Path(root).absolute();obj.path=obj.root/'accounting.sqlite3'
        obj.anchor=obj.root.with_name(obj.root.name+'.identity.json')
        obj.history=history;obj.clock=clock;obj.offline=offline;obj.lock=threading.RLock();obj.db=None
        try:
            if (obj.root.resolve()!=obj.root or not obj.anchor.is_file() or not obj.path.is_file()
                    or obj.path.resolve()!=obj.path or obj.anchor.resolve()!=obj.anchor):raise FinanceError('accounting_missing_or_replaced')
            obj.seal=json.loads(obj.anchor.read_text())
            # Existing DB only. Never CREATE/repair a missing database on open.
            obj.db=sqlite3.connect(obj.path.as_uri()+'?mode=rw',uri=True,isolation_level=None,check_same_thread=False,timeout=10)
            obj.db.row_factory=sqlite3.Row
            obj._integrity()
            if recover:obj._recover()
            return obj
        except (sqlite3.Error,ValueError,OSError,KeyError):
            if obj.db is not None:obj.db.close()
            raise FinanceError('accounting_missing_or_replaced') from None

    def close(self):
        if self.db is not None:self.db.close();self.db=None

    def _integrity(self):
        with self.lock:self._verify_integrity()

    def _verify_integrity(self):
        self.history.verify()
        if (not self.path.is_file() or self.path.stat().st_ino!=self.seal['file_id']
                or not self.anchor.is_file() or self.anchor.resolve()!=self.anchor or json.loads(self.anchor.read_text())!=self.seal
                or self.seal['history_sha256']!=self.history.identity
                or schema_hash(self.db)!=self.seal['schema_sha256']
                or state_hash(self.db)!=self.seal['state_sha256']
                or [tuple(r) for r in self.db.execute('SELECT * FROM m7_metadata')]!=
                    [(self.seal['ledger_id'],self.history.identity)]):raise FinanceError('accounting_missing_or_replaced')

    def _audit(self,ticket,phase):self.db.execute('INSERT INTO m7_audit(ticket,phase,at) VALUES(?,?,?)',(ticket,phase,self.clock()))

    def _rollback(self):
        if self.db.in_transaction:self.db.execute('ROLLBACK')

    def _checkpoint(self):
        # DB commit precedes atomic anchor replacement. A crash in the gap is
        # detected on open and blocks recovery/redispatch; never reseal it on
        # startup. Journal-only rollback, even in-place, cannot erase spending.
        if json.loads(self.anchor.read_text())!=self.seal:raise FinanceError('accounting_missing_or_replaced')
        seal={**self.seal,'state_sha256':state_hash(self.db),'checkpoint_sequence':self.seal['checkpoint_sequence']+1}
        pending=self.anchor.with_name(self.anchor.name+'.pending-'+uuid.uuid4().hex)
        with pending.open('x',encoding='utf-8') as stream:
            json.dump(seal,stream,sort_keys=True);stream.flush()
            import os
            os.fsync(stream.fileno())
        pending.replace(self.anchor);self.seal=seal

    def _recover(self):
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                rows=self.db.execute("SELECT ticket,reservation FROM m7_proposals WHERE status IN ('reserved_offline','consumed_offline')").fetchall()
                for row in rows:
                    self.db.execute("UPDATE kimi_reservations SET status='unresolved',reason='restart_uncertainty' WHERE id=?",(row['reservation'],))
                    self.db.execute("UPDATE m7_proposals SET status='uncertain' WHERE ticket=?",(row['ticket'],))
                    self._audit(row['ticket'],'restart_uncertainty')
                self.db.execute('COMMIT')
                if rows:self._checkpoint()
            except BaseException:self._rollback();raise

    def records(self):return [dict(r) for r in self.db.execute('SELECT * FROM kimi_reservations ORDER BY rowid')]

    def status(self,ticket):
        row=self.db.execute('SELECT * FROM m7_proposals WHERE ticket=?',(ticket,)).fetchone()
        if row is None:raise FinanceError('proposal_missing')
        return dict(row)

    def propose(self,binding,policy):
        if type(policy) is not PricingPolicy:raise FinanceError('pricing_incomplete')
        self._integrity();now=self.clock()
        from learning_os.surface.second_authorization import fingerprints_valid
        if (not isinstance(binding,dict) or set(binding)!=BINDING_FIELDS or binding.get('model')!='kimi-k3'
                or binding.get('endpoint')!=ENDPOINT or binding.get('pricing_snapshot')!=policy.identity
                or binding.get('cache_ttl') not in ('5m','1h')
                or any(not isinstance(binding.get(k),str) or not 0<len(binding[k])<=256 for k in
                    ('session_id','exercise_id','source_version','domain_id','request_state','request_id','instruction_id'))
                or type(binding.get('domain_version')) is not int or binding['domain_version']!=1
                or any(not isinstance(binding.get(k),str) or len(binding[k])!=64
                    or any(c not in '0123456789abcdef' for c in binding[k])
                    for k in ('wire_sha256','financial_evidence_sha256'))
                or not fingerprints_valid(binding['fingerprints'])
                or type(binding['expires_at']) is not int or not now<binding['expires_at']<=min(now+300,policy.data['expires_at'])
                or binding['reserved_micro_usd']!=policy.estimate(binding['wire_bytes'],now)):
            raise FinanceError('proposal_binding_invalid')
        encoded=json.dumps(binding,sort_keys=True,allow_nan=False);bound=digest(binding)
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                old=self.db.execute('SELECT * FROM m7_proposals WHERE request_id=?',(binding['request_id'],)).fetchone()
                if old:
                    if old['binding_hash']!=bound:raise FinanceError('request_identity_conflict')
                    self.db.execute('COMMIT');return dict(old)
                if binding['request_id'] in {r['request_id'] for r in self.history.rows}:raise FinanceError('historical_identity_reuse')
                ticket=uuid.uuid4().hex
                self.db.execute('INSERT INTO m7_prices VALUES(?,?) ON CONFLICT DO NOTHING',(policy.identity,json.dumps(policy.data,sort_keys=True)))
                stored=self.db.execute('SELECT body FROM m7_prices WHERE id=?',(policy.identity,)).fetchone()[0]
                if stored!=json.dumps(policy.data,sort_keys=True):raise FinanceError('pricing_review_conflict')
                self.db.execute('INSERT INTO m7_proposals VALUES(?,?,?,?,?,?,?,NULL)',
                    (ticket,binding['request_id'],encoded,bound,'proposed',now,binding['expires_at']))
                self._audit(ticket,'proposed');self.db.execute('COMMIT')
                self._checkpoint()
                return self.status(ticket)
            except BaseException:self._rollback();raise

    def _transition(self,ticket,bound,old,new):
        self._integrity()
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                row=self.status(ticket)
                if row['status']!=old or row['binding_hash']!=bound or self.clock()>=row['expires']:
                    raise FinanceError('ticket_spent_expired_or_mismatched')
                self.db.execute('UPDATE m7_proposals SET status=? WHERE ticket=?',(new,ticket))
                self._audit(ticket,new);self.db.execute('COMMIT')
                self._checkpoint()
            except BaseException:self._rollback();raise

    def _approve_offline(self,ticket,bound,confirmation):
        if not self.offline or confirmation!=CONFIRM_OFFLINE:raise FinanceError('synthetic_only')
        self._transition(ticket,bound,'proposed','approved_offline')

    def cancel(self,ticket):
        row=self.status(ticket)
        if row['status'] not in ('proposed','approved_offline'):raise FinanceError('ticket_spent_expired_or_mismatched')
        self._transition(ticket,row['binding_hash'],row['status'],'cancelled')

    def _reserve_offline(self,ticket,bound,policy,*,_fault=None,_control=None):
        if _control is not None:
            from learning_os.surface.m7_control import check_admission
            check_admission(self,ticket,_control)
        elif not self.offline:raise FinanceError('synthetic_only')
        if type(policy) is not PricingPolicy:raise FinanceError('pricing_incomplete')
        self._integrity()
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                row=self.status(ticket);b=json.loads(row['binding']);now=self.clock()
                if row['status']!='approved_offline' or row['binding_hash']!=bound or now>=row['expires']:
                    raise FinanceError('ticket_spent_expired_or_mismatched')
                if b['pricing_snapshot']!=policy.identity:raise FinanceError('pricing_snapshot_mismatch')
                amount=policy.estimate(b['wire_bytes'],now)
                history=self.history.rows;rows=self.records()
                if _control is not None:check_admission(self,ticket,_control)
                elif any(r['status'] in ('unresolved','reserved','dispatched') for r in history):raise FinanceError('historical_unresolved')
                if any(r['status'] in ('unresolved','reserved','dispatched') for r in rows):raise FinanceError('concurrency_limited')
                if (now<self.history.control.get('cooldown',0)
                        or sum(r['dispatched'] is not None and r['dispatched']>now-60 for r in history+rows)>=3):raise FinanceError('rate_limited')
                charged=lambda r:(max(r['reserved_micro_usd'],r['cost_micro_usd'] or 0)
                    if r['status'] in ('reserved','dispatched','unresolved') else
                    r['cost_micro_usd'] if r['cost_micro_usd'] is not None else r['reserved_micro_usd'])
                # All historic exposure is carried conservatively into EVERY
                # new window; changing study folders/session/day cannot erase it.
                carried=sum(map(charged,history));day=datetime.fromtimestamp(now,ZoneInfo('America/Sao_Paulo')).date().isoformat()
                if (amount>50000 or carried+sum(charged(r) for r in rows if r['session_id']==b['session_id'])+amount>250000
                        or carried+sum(charged(r) for r in rows if r['day']==day)+amount>1000000
                        or len(history)+sum(r['day']==day for r in rows)>=18):raise FinanceError('budget_exceeded')
                if _fault:_fault('before_reservation')
                identity=uuid.uuid4().hex
                self.db.execute('INSERT INTO kimi_reservations(id,session_id,request_id,generation,day,created,status,body_bytes,reserved_micro_usd) VALUES(?,?,?,1,?,?,\'reserved\',?,?)',
                    (identity,b['session_id'],b['request_id'],day,now,b['wire_bytes'],amount))
                self.db.execute("UPDATE m7_proposals SET status='reserved_offline',reservation=? WHERE ticket=?",(identity,ticket))
                if _fault:_fault('after_reservation_before_commit')
                self._audit(ticket,'reserved_offline');self.db.execute('COMMIT');self._checkpoint();return identity
            except BaseException:self._rollback();raise

    def _consume_offline(self,ticket,bound,*,_control=None):
        if _control is not None:
            from learning_os.surface.m7_control import check_admission
            check_admission(self,ticket,_control)
        elif not self.offline:raise FinanceError('synthetic_only')
        self._integrity()
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                row=self.status(ticket)
                if _control is not None:check_admission(self,ticket,_control)
                if row['status']!='reserved_offline' or row['binding_hash']!=bound or self.clock()>=row['expires']:
                    raise FinanceError('ticket_spent_expired_or_mismatched')
                self.db.execute("UPDATE m7_proposals SET status='consumed_offline' WHERE ticket=?",(ticket,))
                self.db.execute("UPDATE kimi_reservations SET status='dispatched',dispatched=? WHERE id=? AND status='reserved'",(self.clock(),row['reservation']))
                self._audit(ticket,'consumed_offline');self.db.execute('COMMIT')
                self._checkpoint()
            except BaseException:self._rollback();raise

    def uncertain(self,ticket,reason):
        return self._record_uncertainty(ticket,reason)

    def _record_uncertainty(self,ticket,reason,record=None):
        self._integrity()
        if reason not in ('provider_timeout','provider_unavailable','usage_unknown','missing_invoice_evidence'):
            raise FinanceError('financial_diagnostic_invalid')
        row=self.status(ticket)
        if row['status'] not in ('reserved_offline','consumed_offline','uncertain'):raise FinanceError('ticket_spent_expired_or_mismatched')
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                self.db.execute("UPDATE kimi_reservations SET status='unresolved',reason=? WHERE id=?",(reason,row['reservation']))
                if record is not None:
                    self.db.execute('UPDATE kimi_reservations SET cost_micro_usd=?,usage_json=? WHERE id=?',
                        (record['estimated_micro_usd'],json.dumps(record,sort_keys=True),row['reservation']))
                self.db.execute("UPDATE m7_proposals SET status='uncertain' WHERE ticket=?",(ticket,))
                self._audit(ticket,reason);self.db.execute('COMMIT')
                self._checkpoint()
            except BaseException:self._rollback();raise

    def report_usage(self,ticket,usage,policy):
        if type(policy) is not PricingPolicy:raise FinanceError('pricing_incomplete')
        self._integrity();row=self.status(ticket);b=json.loads(row['binding'])
        if row['status']!='consumed_offline' or policy.identity!=b['pricing_snapshot']:
            raise FinanceError('ticket_spent_expired_or_mismatched')
        try:record=policy.usage(usage,b['cache_ttl'],self.clock())
        except FinanceError:self.uncertain(ticket,'usage_unknown');raise
        exceeds=(record['input_tokens']>b['wire_bytes']+1024 or record['output_tokens']>1024
            or record['estimated_micro_usd']>b['reserved_micro_usd'])
        self._record_uncertainty(ticket,'usage_unknown' if exceeds else 'missing_invoice_evidence',record)
        if exceeds:raise FinanceError('usage_unknown')
        return record

    def expire(self):
        self._integrity()
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                rows=self.db.execute("SELECT ticket FROM m7_proposals WHERE status IN ('proposed','approved_offline') AND expires<=?",(self.clock(),)).fetchall()
                for row in rows:
                    self.db.execute("UPDATE m7_proposals SET status='expired' WHERE ticket=?",(row['ticket'],))
                    self._audit(row['ticket'],'expired')
                self.db.execute('COMMIT')
                if rows:self._checkpoint()
                return len(rows)
            except BaseException:self._rollback();raise

    def authorize_real(self,ticket,evidence=None):
        from learning_os.surface.m7_risk import real_preflight
        real_preflight(evidence)

    def dispatch_real(self,ticket,evidence=None):
        from learning_os.surface.m7_risk import real_preflight
        real_preflight(evidence)
