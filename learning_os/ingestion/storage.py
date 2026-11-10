"""Opt-in v3 migration on the existing learner database (legacy v2 stays usable)."""
import hashlib
from functools import lru_cache

SCHEMA = """
CREATE TABLE source_documents(hash TEXT PRIMARY KEY, filename TEXT NOT NULL,
 metadata_json TEXT NOT NULL, page_text TEXT NOT NULL, image BLOB NOT NULL);
CREATE TABLE exercise_packages(hash TEXT PRIMARY KEY, source_hash TEXT NOT NULL REFERENCES source_documents(hash),
 version INTEGER NOT NULL, manifest_json TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0,
 revoked INTEGER NOT NULL DEFAULT 0, UNIQUE(source_hash,version));
CREATE TABLE source_derivations(id INTEGER PRIMARY KEY, package_hash TEXT NOT NULL REFERENCES exercise_packages(hash),
 kind TEXT NOT NULL, text TEXT NOT NULL, parent_json TEXT NOT NULL, reviewer TEXT NOT NULL);
CREATE TABLE package_reviews(package_hash TEXT PRIMARY KEY REFERENCES exercise_packages(hash),
 manifest_hash TEXT NOT NULL, reviewer TEXT NOT NULL);
CREATE TABLE review_closures(package_hash TEXT PRIMARY KEY REFERENCES exercise_packages(hash),
 verified INTEGER NOT NULL DEFAULT 0);
CREATE TABLE answer_exposures(id INTEGER PRIMARY KEY, package_hash TEXT NOT NULL REFERENCES exercise_packages(hash),
 kind TEXT NOT NULL CHECK(kind IN ('statement','answer_page','worked_solution')),
 request_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE session_packages(session_id TEXT PRIMARY KEY REFERENCES exercises(session_id),
 package_hash TEXT NOT NULL REFERENCES exercise_packages(hash));
CREATE TRIGGER approved_package_immutable BEFORE UPDATE OF hash,source_hash,version,manifest_json,approved ON exercise_packages
 WHEN OLD.approved=1 BEGIN SELECT RAISE(ABORT,'approved_package_immutable'); END;
CREATE TRIGGER approved_package_no_delete BEFORE DELETE ON exercise_packages
 WHEN OLD.approved=1 BEGIN SELECT RAISE(ABORT,'approved_package_immutable'); END;
CREATE TRIGGER approved_translation_no_update BEFORE UPDATE ON source_derivations
 WHEN EXISTS(SELECT 1 FROM exercise_packages WHERE hash=OLD.package_hash AND approved=1)
 BEGIN SELECT RAISE(ABORT,'approved_translation_immutable'); END;
CREATE TRIGGER approved_translation_no_delete BEFORE DELETE ON source_derivations
 WHEN EXISTS(SELECT 1 FROM exercise_packages WHERE hash=OLD.package_hash AND approved=1)
 BEGIN SELECT RAISE(ABORT,'approved_translation_immutable'); END;
CREATE TRIGGER exposure_no_delete BEFORE DELETE ON answer_exposures
 BEGIN SELECT RAISE(ABORT,'exposure_append_only'); END;
CREATE TRIGGER exposure_no_update BEFORE UPDATE ON answer_exposures
 BEGIN SELECT RAISE(ABORT,'exposure_append_only'); END;
"""


def checkpoint(stage):
    """Fault-injection seam, never configured by document or HTTP input."""


def upgrade(store):
    from learning_os.harness.store import _statements
    with store.transaction() as db:
        version = db.execute('SELECT version FROM metadata').fetchone()[0]
        if version in (4,5):
            validate_catalog_schema(db)
            return
        if version == 3:
            return
        if version != 2:
            raise RuntimeError('unsupported Learning_OS database version')
        # Trigger bodies contain semicolons: execute them as complete statements.
        tables, triggers = SCHEMA.split('CREATE TRIGGER', 1)
        _statements(db, tables)
        checkpoint('tables')
        for trigger in ('CREATE TRIGGER' + triggers).split('END;'):
            if trigger.strip():
                db.execute(trigger + 'END;')
        checkpoint('triggers')
        if db.execute('PRAGMA foreign_key_check').fetchall():
            raise RuntimeError('migration_foreign_key_failure')
        db.execute('UPDATE metadata SET version=3')
        checkpoint('version')


V4_PACKAGES = """CREATE TABLE exercise_packages_v4(
 hash TEXT PRIMARY KEY, source_hash TEXT NOT NULL REFERENCES source_documents(hash),
 version INTEGER NOT NULL, manifest_json TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0,
 revoked INTEGER NOT NULL DEFAULT 0, exercise_key TEXT NOT NULL CHECK(length(exercise_key)>0),
 UNIQUE(source_hash,exercise_key,version))"""

CATALOG_SCHEMA = """
CREATE TABLE exercise_catalog(
 id TEXT PRIMARY KEY, logical_id TEXT NOT NULL, package_hash TEXT NOT NULL,
 source_hash TEXT NOT NULL, source_version INTEGER NOT NULL CHECK(source_version>0),
 domain_id TEXT NOT NULL, domain_version INTEGER NOT NULL CHECK(domain_version>0),
 domain_hash TEXT NOT NULL, descriptor_json TEXT NOT NULL,
 UNIQUE(logical_id,package_hash,domain_id,domain_version), UNIQUE(id,logical_id));
CREATE TABLE catalog_bindings(
 session_id TEXT PRIMARY KEY REFERENCES exercises(session_id), catalog_id TEXT NOT NULL,
 logical_id TEXT NOT NULL UNIQUE,
 FOREIGN KEY(catalog_id,logical_id) REFERENCES exercise_catalog(id,logical_id));
CREATE TABLE answer_exposure_scopes(
 exposure_id INTEGER NOT NULL REFERENCES answer_exposures(id), logical_id TEXT NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('package','legacy_global_restriction')),
 PRIMARY KEY(exposure_id,logical_id));
CREATE TABLE catalog_migration(
 id INTEGER PRIMARY KEY CHECK(id=1), legacy_exposure_max_id INTEGER NOT NULL CHECK(legacy_exposure_max_id>=0));
CREATE TRIGGER catalog_entry_no_update BEFORE UPDATE ON exercise_catalog
 BEGIN SELECT RAISE(ABORT,'catalog_entry_immutable'); END;
CREATE TRIGGER catalog_entry_no_delete BEFORE DELETE ON exercise_catalog
 BEGIN SELECT RAISE(ABORT,'catalog_entry_immutable'); END;
CREATE TRIGGER catalog_binding_no_update BEFORE UPDATE ON catalog_bindings
 BEGIN SELECT RAISE(ABORT,'catalog_binding_immutable'); END;
CREATE TRIGGER catalog_binding_no_delete BEFORE DELETE ON catalog_bindings
 BEGIN SELECT RAISE(ABORT,'catalog_binding_immutable'); END;
CREATE TRIGGER catalog_migration_no_update BEFORE UPDATE ON catalog_migration
 BEGIN SELECT RAISE(ABORT,'catalog_migration_immutable'); END;
CREATE TRIGGER catalog_migration_no_delete BEFORE DELETE ON catalog_migration
 BEGIN SELECT RAISE(ABORT,'catalog_migration_immutable'); END;
CREATE TRIGGER exposure_scope_no_update BEFORE UPDATE ON answer_exposure_scopes
 BEGIN SELECT RAISE(ABORT,'exposure_scope_append_only'); END;
CREATE TRIGGER exposure_scope_no_delete BEFORE DELETE ON answer_exposure_scopes
 BEGIN SELECT RAISE(ABORT,'exposure_scope_append_only'); END;
CREATE TRIGGER package_key_no_update BEFORE UPDATE OF exercise_key ON exercise_packages
 BEGIN SELECT RAISE(ABORT,'exercise_identity_immutable'); END;
CREATE TRIGGER exposure_scope_after_insert AFTER INSERT ON answer_exposures
 BEGIN INSERT INTO answer_exposure_scopes(exposure_id,logical_id,reason)
 SELECT NEW.id,exercise_key,'package' FROM exercise_packages WHERE hash=NEW.package_hash; END;
"""


def catalog_checkpoint(stage):
    """Offline fault injection only, never controlled by learner/model input."""


def _install(db, schema):
    from learning_os.harness.store import _statements
    tables, triggers = schema.split('CREATE TRIGGER', 1)
    _statements(db, tables)
    for trigger in ('CREATE TRIGGER' + triggers).split('END;'):
        if trigger.strip(): db.execute(trigger + 'END;')


def _replace_packages(db, keys):
    # Drop/recreate only the known v3 triggers within the same transaction.
    # This avoids ALTER validating dangling trigger references during rebuild.
    original = list(db.execute('SELECT rowid,* FROM exercise_packages ORDER BY rowid'))
    for name, in db.execute("SELECT name FROM sqlite_master WHERE type='trigger'").fetchall():
        db.execute('DROP TRIGGER "' + name + '"')
    db.execute(V4_PACKAGES)
    for row in original:
        db.execute('INSERT INTO exercise_packages_v4(rowid,hash,source_hash,version,manifest_json,approved,revoked,exercise_key) VALUES(?,?,?,?,?,?,?,?)',
                   (*tuple(row),keys[row[1]]))
    db.execute('DROP TABLE exercise_packages')
    db.execute('ALTER TABLE exercise_packages_v4 RENAME TO exercise_packages')
    # Preserve every old guard, with the new exercise key also immutable after
    # approval. No manifest, approval, exposure or review record is rewritten.
    triggers = 'CREATE TRIGGER' + SCHEMA.split('CREATE TRIGGER',1)[1]
    triggers = triggers.replace('manifest_json,approved ON','manifest_json,approved,exercise_key ON')
    for trigger in triggers.split('END;'):
        if trigger.strip(): db.execute(trigger + 'END;')


def _signature(db):
    return [(row[0],row[1],' '.join(row[2].split()).rstrip(';')) for row in db.execute(
        "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")]


def _expected_signature(version):
    from learning_os.harness.store import SCHEMA_V1,EXERCISES_V2,EXTENSION
    if version not in (3,4,5):raise RuntimeError('catalog_schema_version_invalid')
    reference=[SCHEMA_V1,EXERCISES_V2,EXTENSION,SCHEMA,V4_PACKAGES,CATALOG_SCHEMA]
    if version==5:
        from learning_os.ingestion.v1_storage import SCHEMA as LEARNING_SCHEMA
        reference.append(LEARNING_SCHEMA)
    key=hashlib.sha256('\0'.join(reference).encode()).hexdigest()
    return _reference_signature(version,key)


@lru_cache(maxsize=8)
def _reference_signature(version,ddl_identity):
    # Only the pure code-owned reference is memoized, as immutable tuples. Actual
    # schema, rows, FK checks and fingerprints are always read/compared afresh.
    # ddl_identity prevents changes to reference DDL from reusing older results.
    import sqlite3
    from learning_os.harness.store import SCHEMA_V1, _statements, _upgrade
    # Reference DDL lives only in memory. Never use executescript against the
    # caller database: its implicit commit would destroy rollback guarantees.
    db = sqlite3.connect(':memory:', isolation_level=None)
    try:
        _statements(db,SCHEMA_V1);_upgrade(db);_install(db,SCHEMA)
        if version in (4,5):
            _replace_packages(db,{})
            _install(db,CATALOG_SCHEMA)
        if version==5:
            from learning_os.ingestion.v1_storage import SCHEMA as LEARNING_SCHEMA
            _install(db,LEARNING_SCHEMA)
        return tuple(_signature(db))
    finally: db.close()


def _validate_schema(db, version):
    if [row[0] for row in db.execute('SELECT version FROM metadata')] != [version]:
        raise RuntimeError('catalog_schema_version_invalid')
    if tuple(_signature(db)) != _expected_signature(version):
        raise RuntimeError('catalog_schema_corrupted')
    if [row[0] for row in db.execute('PRAGMA quick_check')] != ['ok'] or db.execute('PRAGMA foreign_key_check').fetchall():
        raise RuntimeError('catalog_database_integrity_failed')
    for table, attempt in [('drafts','attempt_id'),('slots','attempt_id'),('submissions','attempt_id')]:
        if db.execute('SELECT 1 FROM ' + table + ' v JOIN attempts a ON a.id=v.' + attempt +
                      ' WHERE v.session_id<>a.session_id LIMIT 1').fetchone():
            raise RuntimeError('catalog_attempt_owner_mismatch')
    if db.execute('SELECT 1 FROM attempts a JOIN attempts p ON p.id=a.parent_id WHERE a.session_id<>p.session_id LIMIT 1').fetchone():
        raise RuntimeError('catalog_attempt_owner_mismatch')


def validate_catalog_schema(db):
    version=db.execute('SELECT version FROM metadata').fetchone()[0]
    if version not in (4,5):raise RuntimeError('catalog_schema_version_invalid')
    _validate_schema(db,version)
    marker = db.execute('SELECT legacy_exposure_max_id FROM catalog_migration WHERE id=1').fetchone()
    if not marker: raise RuntimeError('catalog_migration_incomplete')
    if db.execute('''SELECT 1 FROM answer_exposures e JOIN exercise_packages p ON p.hash=e.package_hash
        WHERE NOT EXISTS(SELECT 1 FROM answer_exposure_scopes s WHERE s.exposure_id=e.id AND s.logical_id=p.exercise_key)
        OR (e.id<=? AND NOT EXISTS(SELECT 1 FROM answer_exposure_scopes s
            WHERE s.exposure_id=e.id AND s.logical_id='kiselev-p25-addition')) LIMIT 1''',(marker[0],)).fetchone():
        raise RuntimeError('catalog_exposure_scope_missing')


def upgrade_catalog(store):
    """Explicit v3 -> v4, never called by a launcher or an ordinary Store open.

    Source/context proofs and pedagogical records are copied, never synthesized.
    A later certified integration is required before any v4 browser activation.
    """
    from learning_os.harness.exercise_catalog import (_legacy_specs,_insert_entries,
        _insert_bindings,validate_catalog)
    db = store.db
    with store.lock:
        if db.in_transaction: raise RuntimeError('catalog_migration_transaction_active')
        versions = [row[0] for row in db.execute('SELECT version FROM metadata')]
        if versions in ([4],[5]):
            validate_catalog_schema(db);validate_catalog(store)
            return
        if versions != [3]: raise RuntimeError('unsupported Learning_OS database version')
        if db.execute('PRAGMA foreign_keys').fetchone()[0] != 1:
            raise RuntimeError('catalog_foreign_keys_required')
        db.execute('PRAGMA foreign_keys=OFF')
        try:
            db.execute('BEGIN IMMEDIATE')
            _validate_schema(db,3)
            specs,keys = _legacy_specs(store)
            if db.execute('SELECT 1 FROM answer_exposures WHERE id<=0 LIMIT 1').fetchone():
                raise RuntimeError('catalog_exposure_identity_invalid')
            catalog_checkpoint('validated')
            _replace_packages(db,keys)
            catalog_checkpoint('packages')
            _install(db,CATALOG_SCHEMA)
            _insert_entries(db,specs)
            catalog_checkpoint('catalog')
            _insert_bindings(store,specs)
            catalog_checkpoint('bindings')
            db.execute('''INSERT INTO answer_exposure_scopes SELECT e.id,p.exercise_key,'package'
                FROM answer_exposures e JOIN exercise_packages p ON p.hash=e.package_hash''')
            # Old exposed() was global for the single Kiselev item. Preserve
            # that historical restriction even for unattributable legacy rows.
            db.execute("""INSERT OR IGNORE INTO answer_exposure_scopes
                SELECT id,'kiselev-p25-addition','legacy_global_restriction' FROM answer_exposures""")
            db.execute('INSERT INTO catalog_migration SELECT 1,COALESCE(MAX(id),0) FROM answer_exposures')
            catalog_checkpoint('exposures')
            db.execute('UPDATE metadata SET version=4')
            validate_catalog_schema(db);validate_catalog(store)
            catalog_checkpoint('version')
            db.commit()
        except BaseException:
            db.rollback()
            raise
        finally:
            db.execute('PRAGMA foreign_keys=ON')
