"""Explicit fresh offline application state, separate from historical profiles.

This is a storage lifecycle, not activation authority. The release supervisor
must separately verify the release before exposing any browser or model path.
An incomplete creation remains inspectable and is never repaired automatically.
"""
import json
import os
import re
import sqlite3
import uuid
from dataclasses import dataclass
from pathlib import Path

_PROTECTED = {'.hermes', 'hermes', 'profiles', '.aws', '.learning-os-gate-b',
              '.learning-os-offline-state', '.learning-os-arithmetic-state',
              '.learning-os-m7-accounting', '.git'}
_FIELDS = {'schema', 'id', 'root', 'name', 'status', 'mode'}


class ProfileError(ValueError):
    pass


def _base(value):
    root = Path(value)
    if (not root.is_absolute() or root.name != '.learning-os-app-state'
            or str(root).startswith(('\\\\', '//')) or '..' in root.parts
            or any(p.lower() in _PROTECTED for p in root.parts)
            or any(p.is_symlink() or p.is_junction() for p in (root, *root.parents))):
        raise ProfileError('app_profile_root_refused')
    return root.resolve()


@dataclass(frozen=True)
class ProfileProposal:
    root: Path
    identity: str
    name: str

    @property
    def folder(self):
        return self.root/self.identity

    @property
    def confirmation(self):
        return 'CREATE NEW OFFLINE PROFILE '+self.identity


def propose_profile(root, name):
    root = _base(root)
    if type(name) is not str or not 1 <= len(name.strip()) <= 80 or any(ord(c) < 32 for c in name):
        raise ProfileError('app_profile_name_invalid')
    return ProfileProposal(root, uuid.uuid4().hex, name.strip())


def _write(path, value):
    with path.open('x', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=True, sort_keys=True)
        stream.write('\n'); stream.flush(); os.fsync(stream.fileno())


def create_profile(proposal, confirmation, *, prepare_sources=None, schema_version=4):
    if type(schema_version) is not int or schema_version not in (4,5):
        raise ProfileError('app_profile_version_unsupported')
    if (type(proposal) is not ProfileProposal or confirmation != proposal.confirmation
            or not re.fullmatch('[a-f0-9]{32}', proposal.identity)):
        raise ProfileError('app_profile_confirmation_required')
    root = _base(proposal.root)
    # Revalidate names even for a manually constructed proposal.
    if propose_profile(root, proposal.name).name != proposal.name:
        raise ProfileError('app_profile_name_invalid')
    root.mkdir(parents=True, exist_ok=True)
    folder = root/proposal.identity
    try:
        folder.mkdir(exist_ok=False)
    except FileExistsError:
        raise ProfileError('app_profile_already_exists') from None
    value = {'schema': 1, 'id': proposal.identity, 'root': str(folder),
             'name': proposal.name, 'status': 'creating', 'mode': 'offline-mock-only'}
    if schema_version==5:value.update(schema=2,database_version=5)
    _write(folder/'profile.json', value)
    from learning_os.harness.policy import Harness
    from learning_os.ingestion.storage import upgrade, upgrade_catalog
    try:
        harness = Harness(folder/'learning-os.sqlite3')
        try:
            # Only the new exclusive empty profile is initialized. Existing
            # learner databases are never passed to this creation path.
            harness.begin_complete('p')
            upgrade(harness._store)
            # Trusted desktop review callback, never an HTTP/model field. It
            # runs only inside this newly created profile, before v4 binding.
            if prepare_sources is not None:
                prepare_sources(harness)
            upgrade_catalog(harness._store)
            if schema_version==5:
                from learning_os.ingestion.v1_storage import upgrade_learning
                upgrade_learning(harness._store)
        finally:
            harness.close()
        _write(folder/'profile.ready.json', {**value, 'status': 'ready'})
        os.replace(folder/'profile.ready.json', folder/'profile.json')
        return open_profile(folder)
    except Exception:
        raise ProfileError('app_profile_initialization_incomplete') from None


def open_profile(folder):
    """Read-only admission check. Does not call Harness or perform migration."""
    try:
        folder = Path(folder)
        if (not re.fullmatch('[a-f0-9]{32}', folder.name)
                or _base(folder.parent)/folder.name != folder
                or folder.is_symlink() or folder.is_junction()):
            raise ProfileError('app_profile_unrecognized')
        marker = folder/'profile.json'
        database = folder/'learning-os.sqlite3'
        for file in (marker, database):
            if file.is_symlink() or file.is_junction() or not file.is_file():
                raise ProfileError('app_profile_unrecognized')
        if marker.stat().st_size > 2048:
            raise ProfileError('app_profile_unrecognized')
        value = json.loads(marker.read_bytes())
        if type(value) is not dict:raise ProfileError('app_profile_unrecognized')
        version=4 if value.get('schema')==1 else 5 if value.get('schema')==2 else None
        fields=_FIELDS if version==4 else _FIELDS|{'database_version'}
        if (set(value) != fields or type(value.get('schema')) is not int or version is None
                or (version==5 and (type(value['database_version']) is not int or value['database_version']!=5))
                or value['id'] != folder.name or value['root'] != str(folder)
                or value['status'] != 'ready' or value['mode'] != 'offline-mock-only'
                or propose_profile(folder.parent, value['name']).name != value['name']):
            raise ProfileError('app_profile_unrecognized')
        # mode=ro prevents Store's automatic legacy upgrade. Do not accept an
        # incompatible version just because it has our marker.
        db = sqlite3.connect(database.as_uri()+'?mode=ro', uri=True)
        try:
            if db.execute('SELECT version FROM metadata').fetchall() != [(version,)]:
                raise ProfileError('app_profile_version_unsupported')
            if db.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
                raise ProfileError('app_profile_corrupt')
            if db.execute('PRAGMA foreign_key_check').fetchall():
                raise ProfileError('app_profile_corrupt')
        finally:
            db.close()
        return folder
    except ProfileError:
        raise
    except (OSError, ValueError, TypeError, sqlite3.Error):
        raise ProfileError('app_profile_unrecognized') from None
