"""Durable owned-context lifetime for private source administration.

Uses the existing surface journal and catalog-owner protocol. This records only
process identity, never source text, model data or financial authorization.
"""
import json
import sqlite3
from pathlib import Path

from learning_os.surface.catalog_browser import process_stamp,verify_previous_owner


class PrivateOwnerJournal:
    def __init__(self,session,journal):
        from learning_os.surface.library_review import SourceIntake,LibraryReview
        from learning_os.surface.grounding_review import GroundingEditor,GroundingReview
        from learning_os.surface.derived_review import DerivedReview
        if type(session) not in (SourceIntake,LibraryReview,GroundingEditor,GroundingReview,DerivedReview):raise ValueError('private_actor_required')
        database=Path(session.harness._store.db.execute('PRAGMA database_list').fetchone()[2]).resolve()
        if Path(journal).resolve()!=database.parent/'surface.sqlite3':raise ValueError('private_journal_binding_invalid')
        if any(p.is_symlink() or p.is_junction() for p in (Path(journal),*Path(journal).parents)):
            raise ValueError('private_journal_path_invalid')
        self.db=sqlite3.connect(journal,isolation_level=None)
        try:
            self.db.execute('CREATE TABLE IF NOT EXISTS catalog_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1),status TEXT NOT NULL,pids TEXT NOT NULL)')
            old=self.db.execute('SELECT status,pids FROM catalog_owner WHERE singleton=1').fetchone()
            if old and old[0]!='closed':verify_previous_owner(old[0],json.loads(old[1]))
        except BaseException:self.db.close();raise

    def opening(self):self.db.execute("INSERT OR REPLACE INTO catalog_owner VALUES(1,'opening','[]')")

    def opened(self,owner):
        owner.job.capture()
        rows=[{'pid':pid,'created':stamp} for pid in owner.job.members if (stamp:=process_stamp(pid)) is not None]
        if not rows:raise RuntimeError('private_owner_inventory_empty')
        self.db.execute("UPDATE catalog_owner SET status='open',pids=? WHERE singleton=1",(json.dumps(rows),))

    def closed(self,owner):
        if not owner.closed or owner.evidence.get('handles_released') is not True:
            raise RuntimeError('private_context_closure_unverified')
        self.db.execute("UPDATE catalog_owner SET status='closed',pids='[]' WHERE singleton=1")

    def close(self):self.db.close()
