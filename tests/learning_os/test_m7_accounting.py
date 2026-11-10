import copy
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from learning_os.surface.m7_accounting import Milestone7Accounting,HistorySet
from learning_os.surface.m7_pricing import FinanceError,PricingPolicy,digest
from tests.learning_os.m7_finance_fixture import NOW,policy_data,synthetic_history,call_binding


class AccountingTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-7b-test-');self.addCleanup(self.temp.cleanup)
        self.home=Path(self.temp.name);self.clock=lambda:NOW
        self.history=synthetic_history(self.home)
        self.policy=PricingPolicy(policy_data());self.binding=call_binding(self.policy)
        self.store=Milestone7Accounting._create_test(self.home/'durable',self.history,self.clock)
        self.addCleanup(lambda:self.store.close())

    def proposed(self):return self.store.propose(self.binding,self.policy)

    def approved(self):
        proposal=self.proposed()
        self.store._approve_offline(proposal['ticket'],proposal['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')
        return proposal

    def reserved(self):
        p=self.approved();return p,self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy)

    def test_proposal_is_not_authority_and_real_calls_are_unavailable(self):
        p=self.proposed();self.assertEqual(p['status'],'proposed')
        self.assertEqual(self.store.records(),[])
        for action in (self.store.authorize_real,self.store.dispatch_real):
            with self.assertRaisesRegex(FinanceError,'individual_approval_required'):action(p['ticket'],{'proven':True})
        self.assertEqual(self.store.records(),[])

    def test_missing_or_changed_binding_fields_are_refused(self):
        for key in self.binding:
            data=copy.deepcopy(self.binding);data.pop(key)
            with self.assertRaises(FinanceError):self.store.propose(data,self.policy)
        p=self.approved()
        with self.assertRaises(FinanceError):self.store._reserve_offline(p['ticket'],'f'*64,self.policy)

    def test_one_use_persists_and_replay_conflicts_are_denied(self):
        p,reservation=self.reserved()
        self.store._consume_offline(p['ticket'],p['binding_hash'])
        for action in (self.store._consume_offline,self.store._reserve_offline):
            args=(p['ticket'],p['binding_hash'])+((self.policy,) if action==self.store._reserve_offline else ())
            with self.assertRaises(FinanceError):action(*args)
        self.assertEqual(len(self.store.records()),1)
        self.assertEqual(self.proposed()['ticket'],p['ticket'])
        changed={**self.binding,'wire_sha256':'b'*64}
        with self.assertRaises(FinanceError):self.store.propose(changed,self.policy)

    def test_cancel_and_expire_never_release_a_consumed_reservation(self):
        p=self.proposed();self.store.cancel(p['ticket'])
        with self.assertRaises(FinanceError):self.store._approve_offline(p['ticket'],p['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')
        p2=self.store.propose({**self.binding,'request_id':'second'},self.policy)
        self.store.clock=lambda:NOW+301
        with self.assertRaises(FinanceError):self.store._approve_offline(p2['ticket'],p2['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')

    def test_concurrency_and_historical_unknown_hold_block_new_reservations(self):
        self.reserved()
        p=self.store.propose({**self.binding,'request_id':'other'},self.policy)
        self.store._approve_offline(p['ticket'],p['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')
        with self.assertRaisesRegex(FinanceError,'concurrency_limited'):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy)

    def test_legacy_unresolved_hold_cannot_be_bypassed_by_new_journal(self):
        history=synthetic_history(self.home/'unknown',unresolved=True)
        s=Milestone7Accounting._create_test(self.home/'unknown-durable',history,self.clock)
        try:
            p=s.propose(self.binding,self.policy)
            s._approve_offline(p['ticket'],p['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')
            with self.assertRaisesRegex(FinanceError,'historical_unresolved'):s._reserve_offline(p['ticket'],p['binding_hash'],self.policy)
        finally:s.close()

    def test_crash_before_reservation_rolls_back_atomically(self):
        p=self.approved()
        def crash(stage):raise OSError('synthetic crash')
        with self.assertRaises(OSError):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy,_fault=crash)
        self.assertEqual(self.store.records(),[])
        self.assertEqual(self.store.status(p['ticket'])['status'],'approved_offline')

    def test_restart_after_reservation_is_conservative_and_never_redispatches(self):
        p,reservation=self.reserved();self.store.close()
        self.store=Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)
        self.assertEqual(self.store.records()[0]['status'],'unresolved')
        self.assertEqual(self.store.status(p['ticket'])['status'],'uncertain')
        with self.assertRaises(FinanceError):self.store._consume_offline(p['ticket'],p['binding_hash'])
        self.assertEqual(len(self.store.records()),1)

    def test_missing_or_replaced_financial_journal_fails_closed(self):
        self.store.close();path=self.home/'durable/accounting.sqlite3'
        saved=path.read_bytes();path.unlink()
        with self.assertRaises(FinanceError):Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)
        path.write_bytes(saved)
        # Replacement at a new file identity is not silently accepted.
        alternate=path.with_suffix('.replacement');alternate.write_bytes(saved);alternate.replace(path)
        with self.assertRaises(FinanceError):Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)

    def test_missing_anchor_never_initializes_an_empty_ledger(self):
        self.store.close();(self.home/'durable.identity.json').unlink()
        with self.assertRaises(FinanceError):Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)
        with self.assertRaises(FinanceError):Milestone7Accounting._create_test(self.home/'durable',self.history,self.clock)

    def test_replaced_legacy_journal_is_detected_before_any_mutation(self):
        self.history.paths[0].write_bytes(b'replaced')
        with self.assertRaises(FinanceError):self.proposed()
        self.assertEqual(self.store.records(),[])

    def test_schema_corruption_is_not_repaired(self):
        self.store.db.execute('DROP TRIGGER m7_audit_no_delete');self.store.close()
        with self.assertRaises(FinanceError):Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)

    def test_usage_without_invoice_evidence_stays_unresolved(self):
        p,reservation=self.reserved();self.store._consume_offline(p['ticket'],p['binding_hash'])
        usage={'prompt_tokens':600,'completion_tokens':900,'prompt_tokens_details':{'cached_tokens':100,'cache_write_tokens':200}}
        record=self.store.report_usage(p['ticket'],usage,self.policy)
        self.assertFalse(record['provider_invoice_verified'])
        self.assertEqual(self.store.records()[0]['status'],'unresolved')
        with self.assertRaises(FinanceError):self.store.cancel(p['ticket'])

    def test_uncertain_timeout_does_not_release_or_duplicate(self):
        p,reservation=self.reserved();self.store._consume_offline(p['ticket'],p['binding_hash'])
        self.store.uncertain(p['ticket'],'provider_timeout')
        row=self.store.records()[0];self.assertEqual(row['status'],'unresolved');self.assertEqual(row['reserved_micro_usd'],self.binding['reserved_micro_usd'])
        self.assertEqual(self.proposed()['ticket'],p['ticket'])

    def test_audit_cannot_be_updated_or_deleted(self):
        self.proposed()
        for sql in ('DELETE FROM m7_audit','UPDATE m7_audit SET phase="changed"'):
            with self.assertRaises(sqlite3.IntegrityError):self.store.db.execute(sql)

    def seed_charge(self,identity,*,cost=1,session='other-session',day='2026-10-23',dispatched=None):
        self.store.db.execute('INSERT INTO kimi_reservations(id,session_id,request_id,generation,day,created,dispatched,status,body_bytes,reserved_micro_usd,cost_micro_usd) VALUES(?,?,?,1,?,?,?,\'settled\',100,?,?)',
            (identity,session,identity,day,NOW-1000,dispatched,cost,cost))
        self.store._checkpoint()

    def test_session_and_daily_limits_include_legacy_exposure(self):
        for index,(cost,session) in enumerate(((200000,'synthetic-session'),(950000,'other-session'))):
            self.store.db.execute('DELETE FROM kimi_reservations')
            self.seed_charge('charge-'+str(index),cost=cost,session=session)
            p=self.store.propose({**self.binding,'request_id':'quota-'+str(index)},self.policy)
            self.store._approve_offline(p['ticket'],p['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')
            with self.assertRaisesRegex(FinanceError,'budget_exceeded'):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy)

    def test_eighteen_requests_daily_and_three_rpm_are_preserved(self):
        for i in range(15):self.seed_charge('day-'+str(i))
        p=self.approved()
        with self.assertRaisesRegex(FinanceError,'budget_exceeded'):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy)
        self.store.db.execute('DELETE FROM kimi_reservations')
        for i in range(3):self.seed_charge('rpm-'+str(i),dispatched=NOW-1)
        with self.assertRaisesRegex(FinanceError,'rate_limited'):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy)

    def test_concurrent_offline_reservations_have_one_winner(self):
        from concurrent.futures import ThreadPoolExecutor
        proposals=[]
        for i in range(2):
            p=self.store.propose({**self.binding,'request_id':'concurrent-'+str(i)},self.policy)
            self.store._approve_offline(p['ticket'],p['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST');proposals.append(p)
        def reserve(p):
            try:self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy);return 'reserved'
            except FinanceError as error:return str(error)
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(reserve,proposals))
        self.assertCountEqual(results,['reserved','concurrency_limited']);self.assertEqual(len(self.store.records()),1)

    def test_expiration_is_persisted_and_does_not_create_reservation(self):
        p=self.proposed();self.store.clock=lambda:NOW+301
        self.assertEqual(self.store.expire(),1);self.assertEqual(self.store.status(p['ticket'])['status'],'expired')
        self.assertEqual(self.store.expire(),0);self.assertEqual(self.store.records(),[])

    def test_restart_after_consumption_keeps_permanent_uncertainty(self):
        p,reservation=self.reserved();self.store._consume_offline(p['ticket'],p['binding_hash']);self.store.close()
        self.store=Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)
        self.assertEqual(self.store.records()[0]['status'],'unresolved')
        with self.assertRaises(FinanceError):self.store._approve_offline(p['ticket'],p['binding_hash'],'APPROVE ONE SYNTHETIC LOCAL HTTPS REQUEST')

    def test_history_bytes_are_unchanged_after_proposal_and_uncertain_use(self):
        before=[p.read_bytes() for p in self.history.paths]
        p,reservation=self.reserved();self.store._consume_offline(p['ticket'],p['binding_hash']);self.store.uncertain(p['ticket'],'provider_timeout')
        self.assertEqual(before,[p.read_bytes() for p in self.history.paths])

    def test_financial_journal_is_independent_of_study_folder_changes(self):
        self.proposed()
        for name in ('study-one','study-two'):(self.home/name).mkdir()
        self.store.close();self.store=Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)
        self.assertEqual(self.proposed()['status'],'proposed')
        self.assertEqual(self.store.db.execute('SELECT count(*) FROM m7_proposals').fetchone()[0],1)

    def test_failed_initialization_cannot_be_silently_repeated(self):
        root=self.home/'partial';root.mkdir()
        with self.assertRaises(FinanceError):Milestone7Accounting._create_test(root,self.history,self.clock)
        self.assertEqual(list(root.iterdir()),[])

    def test_crash_inside_reservation_transaction_rolls_back_ticket_and_row(self):
        p=self.approved()
        def fault(stage):
            if stage=='after_reservation_before_commit':raise OSError('synthetic transaction crash')
        with self.assertRaises(OSError):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy,_fault=fault)
        self.assertEqual(self.store.records(),[]);self.assertEqual(self.store.status(p['ticket'])['status'],'approved_offline')

    def test_usage_over_output_limit_keeps_full_reservation_and_numeric_evidence(self):
        p,reservation=self.reserved();self.store._consume_offline(p['ticket'],p['binding_hash'])
        with self.assertRaisesRegex(FinanceError,'usage_unknown'):self.store.report_usage(p['ticket'],
            {'prompt_tokens':600,'completion_tokens':1025,'prompt_tokens_details':{'cached_tokens':0,'cache_write_tokens':0}},self.policy)
        row=self.store.records()[0]
        self.assertEqual(row['status'],'unresolved');self.assertEqual(row['reserved_micro_usd'],self.binding['reserved_micro_usd'])
        self.assertEqual(json.loads(row['usage_json'])['output_tokens'],1025)

    def test_in_place_rollback_of_journal_is_detected_by_external_checkpoint(self):
        path=self.store.path;before=path.read_bytes();self.proposed();self.store.close()
        path.write_bytes(before)
        with self.assertRaises(FinanceError):Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)

    def test_crash_after_commit_before_checkpoint_preserves_primary_error_and_blocks(self):
        from unittest.mock import patch
        p=self.approved()
        with patch.object(self.store,'_checkpoint',side_effect=OSError('synthetic checkpoint crash')):
            with self.assertRaises(OSError):self.store._reserve_offline(p['ticket'],p['binding_hash'],self.policy)
        self.assertEqual(self.store.records()[0]['status'],'reserved')
        self.store.close()
        with self.assertRaises(FinanceError):Milestone7Accounting._open_test(self.home/'durable',self.history,self.clock)


if __name__=='__main__':unittest.main()
