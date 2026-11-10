"""Separate relational state. Completed attempts and input events are auditable."""
import sqlite3
import threading
import time
from contextlib import contextmanager

SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS metadata(version INTEGER NOT NULL);
INSERT INTO metadata SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM metadata);
CREATE TABLE IF NOT EXISTS exercises(
 session_id TEXT PRIMARY KEY, target_id TEXT NOT NULL, item_id TEXT NOT NULL,
 target_json TEXT NOT NULL, phase TEXT NOT NULL,
 hint_level TEXT NOT NULL, source_visibility TEXT NOT NULL CHECK(source_visibility='hidden'),
 current_attempt TEXT, stopped INTEGER NOT NULL DEFAULT 0, UNIQUE(target_id,item_id));
CREATE TABLE IF NOT EXISTS attempts(
 id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES exercises(session_id),
 parent_id TEXT REFERENCES attempts(id), kind TEXT NOT NULL, status TEXT NOT NULL,
 production TEXT NOT NULL, values_json TEXT NOT NULL, hint_level TEXT NOT NULL,
 source_visibility TEXT NOT NULL, verification_json TEXT NOT NULL,
 diagnosis TEXT, unaided INTEGER NOT NULL DEFAULT 0, eligible INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS submissions(
 session_id TEXT NOT NULL REFERENCES exercises(session_id), turn_id TEXT NOT NULL,
 raw_json TEXT NOT NULL, attempt_id TEXT NOT NULL REFERENCES attempts(id), response_json TEXT NOT NULL,
 PRIMARY KEY(session_id,turn_id));
CREATE TABLE IF NOT EXISTS slots(
 session_id TEXT NOT NULL REFERENCES exercises(session_id), name TEXT NOT NULL,
 attempt_id TEXT NOT NULL REFERENCES attempts(id), PRIMARY KEY(session_id,name));
CREATE TABLE IF NOT EXISTS accepted_turns(
 session_id TEXT NOT NULL REFERENCES exercises(session_id), turn_id TEXT NOT NULL,
 instruction TEXT NOT NULL, action_kind TEXT NOT NULL, PRIMARY KEY(session_id,turn_id));
CREATE TABLE IF NOT EXISTS violations(
 session_id TEXT NOT NULL REFERENCES exercises(session_id), turn_id TEXT NOT NULL,
 count INTEGER NOT NULL, last_code TEXT NOT NULL, PRIMARY KEY(session_id,turn_id));
"""

EXERCISES_V2 = """CREATE TABLE exercises_v2(
 session_id TEXT PRIMARY KEY, target_id TEXT NOT NULL, item_id TEXT NOT NULL,
 target_json TEXT NOT NULL, phase TEXT NOT NULL,
 hint_level TEXT NOT NULL, source_visibility TEXT NOT NULL
 CHECK(source_visibility='hidden' OR (phase='Input' AND source_visibility='visible')),
 current_attempt TEXT, stopped INTEGER NOT NULL DEFAULT 0, UNIQUE(target_id,item_id))"""
EXTENSION = """
CREATE TABLE session_details(
 session_id TEXT PRIMARY KEY REFERENCES exercises(session_id), package_hash TEXT NOT NULL,
 reading_provenance TEXT NOT NULL, source_revoked INTEGER NOT NULL DEFAULT 0,
 close_token TEXT, close_request TEXT, closed_boundary INTEGER NOT NULL DEFAULT 0,
 end_reason TEXT);
CREATE TABLE sources(id TEXT PRIMARY KEY, hash TEXT NOT NULL, label TEXT NOT NULL,
 role TEXT NOT NULL, lineage TEXT NOT NULL);
CREATE TABLE source_evidence(id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(id),
 locator_json TEXT NOT NULL, verbatim TEXT NOT NULL, modality TEXT NOT NULL,
 confidence TEXT NOT NULL, method TEXT NOT NULL);
CREATE TABLE source_claims(id TEXT PRIMARY KEY, normalized_text TEXT NOT NULL, support_status TEXT NOT NULL);
CREATE TABLE source_links(claim_id TEXT REFERENCES source_claims(id), evidence_id TEXT REFERENCES source_evidence(id),
 anchor TEXT NOT NULL, equivalence TEXT NOT NULL, PRIMARY KEY(claim_id,evidence_id));
CREATE TABLE drafts(session_id TEXT PRIMARY KEY REFERENCES exercises(session_id),
 attempt_id TEXT NOT NULL REFERENCES attempts(id), revision INTEGER NOT NULL,
 production TEXT NOT NULL, values_json TEXT NOT NULL, request_id TEXT NOT NULL, body_hash TEXT NOT NULL);
"""
# Kept as the explicit legacy fixture for migration tests; runtime creation below
# initializes version 2 transactionally, without executescript's implicit commit.
SCHEMA = SCHEMA_V1


def _statements(db, text):
    for statement in text.split(';'):
        if statement.strip(): db.execute(statement)


def _migration_checkpoint(stage):
    """Fault-injection seam for offline rollback tests; no external configuration."""


def _upgrade(db):
    db.execute(EXERCISES_V2)
    db.execute('INSERT INTO exercises_v2 SELECT * FROM exercises')
    _migration_checkpoint('copied')
    db.execute('DROP TABLE exercises')
    db.execute('ALTER TABLE exercises_v2 RENAME TO exercises')
    _migration_checkpoint('replaced')
    _statements(db, EXTENSION)
    _migration_checkpoint('extended')
    db.execute('UPDATE metadata SET version=2')
    if db.execute('PRAGMA foreign_key_check').fetchall():
        raise RuntimeError('migration_foreign_key_failure')


class Store:
    def __init__(self, path):
        self.transaction_seconds = self.commit_seconds = 0.0
        self.transactions = 0
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        try:
            tables = {row[0] for row in self.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if tables:
                if "metadata" not in tables:
                    raise RuntimeError("not a Learning_OS database")
                versions = [row[0] for row in self.db.execute("SELECT version FROM metadata")]
                if versions not in ([1], [2], [3], [4], [5]):
                    raise RuntimeError("unsupported Learning_OS database version")
                if versions in ([4],[5]):
                    from learning_os.ingestion.storage import validate_catalog_schema
                    from learning_os.harness.exercise_catalog import validate_catalog
                    validate_catalog_schema(self.db)
                    if versions==[5]:
                        from learning_os.ingestion.v1_storage import validate_learning_schema
                        validate_learning_schema(self.db)
                    validate_catalog(self)
            else:
                versions = []
            # Disable FK enforcement before BEGIN only for the table rebuild;
            # foreign_key_check runs before commit. Child FK names stay stable.
            self.db.execute('PRAGMA foreign_keys=OFF')
            self.db.execute('BEGIN IMMEDIATE')
            try:
                if not tables: _statements(self.db, SCHEMA_V1)
                if versions not in ([2], [3], [4], [5]): _upgrade(self.db)
                self.db.commit()
            except BaseException:
                self.db.rollback()
                raise
            finally:
                self.db.execute('PRAGMA foreign_keys=ON')
        except BaseException:
            self.db.close()
            raise

    @contextmanager
    def transaction(self):
        with self.lock:
            started = time.perf_counter()
            try:
                self.db.execute("BEGIN IMMEDIATE")
                try:
                    yield self.db
                except BaseException:
                    self.db.rollback()
                    raise
                else:
                    committing = time.perf_counter()
                    try: self.db.commit()
                    finally: self.commit_seconds += time.perf_counter() - committing
            finally:
                self.transaction_seconds += time.perf_counter() - started
                self.transactions += 1

    def close(self):
        with self.lock:
            self.db.close()
