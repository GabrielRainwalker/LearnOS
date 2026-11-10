"""Current-Windows-user integrity for metadata, never a runtime permit.

DPAPI is not attestation against the account owner modifying trusted code. A
seal must additionally be bound to fresh certification by the release issuer.
No credential files or provider profiles are opened by this module.
"""
import ctypes
import hashlib
import hmac
import json
import os
import re
from pathlib import Path
from types import MappingProxyType

from learning_os.surface.projection import PIN

CAPABILITIES = MappingProxyType({
    'offline_session': True, 'real_provider': False,
    'provider_credentials': False, 'live_grants': False,
    'learner_code_execution': False, 'real_state_migration': False,
})
_FIELDS = {'schema', 'scope', 'release_id', 'root', 'fingerprints', 'run_id',
           'run_manifest_sha256', 'acceptance_sha256', 'issued_at', 'capabilities'}
_FP = {'hermes_commit', 'application', 'hermes_code', 'dependencies', 'runtime_configuration'}
_EXTRA_FP = {'hermes_provider_registry', 'hermes_root_code', 'core_python', 'hermes_python',
             'browser_node', 'browser_executable', 'hermes_python_library', 'hermes_python_dlls',
             'core_python_library', 'hermes_tls_data', 'budget_timezone_data', 'browser_driver',
             'browser_api', 'source_package', 'source_manifest', 'source_material',
             'complete_session_configuration', 'imported_document', 'pdf_configuration',
             'pdf_toolchain', 'm7_financial_configuration', 'release_configuration',
             'desktop_python', 'desktop_tcl', 'core_python_dlls', 'browser_runtime'}
_MAX = 32768
_MAGIC = b'LOS-RELEASE-1\x00'


class ReleaseError(ValueError):
    """Fixed public diagnostic; never include native buffers or decoded data."""


def _root(value):
    path = Path(value)
    if (not path.is_absolute() or str(path).startswith(('\\\\', '//'))
            or any(p.lower() in {'.hermes', 'profiles', '.aws', '.learning-os-gate-b',
                                  '.learning-os-m7-accounting'} for p in path.parts)
            or '..' in path.parts):
        raise ReleaseError('release_root_refused')
    # Check every ancestor before resolve/access; junctions and symlinks are not
    # acceptable alternate paths to a trusted installation.
    if any(p.is_symlink() or (hasattr(p, 'is_junction') and p.is_junction())
           for p in (path, *path.parents)) or not path.is_dir():
        raise ReleaseError('release_root_refused')
    return path.resolve()


def _hash(value, size=64):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{'+str(size)+'}', value) is not None


def _fingerprints(value):
    if (type(value) is not dict or not _FP.issubset(value) or set(value)-(_FP | _EXTRA_FP)
            or value['hermes_commit'] != PIN
            or any(not _hash(v, 40 if k == 'hermes_commit' else 64) for k, v in value.items())):
        raise ReleaseError('release_fingerprint_invalid')


def _validate(value, root):
    if (type(value) is not dict or set(value) != _FIELDS
            or type(value['schema']) is not int or value['schema'] != 1
            or value['scope'] != 'offline-release-metadata'
            or value['root'] != str(root)
            or type(value['issued_at']) is not int or value['issued_at'] <= 0
            or not _hash(value['release_id'], 32) or not _hash(value['run_id'], 32)
            or not _hash(value['run_manifest_sha256']) or not _hash(value['acceptance_sha256'])
            or type(value['capabilities']) is not dict
            or set(value['capabilities']) != set(CAPABILITIES)
            or any(type(value['capabilities'][k]) is not bool
                   or value['capabilities'][k] is not v for k, v in CAPABILITIES.items())):
        raise ReleaseError('release_metadata_invalid')
    _fingerprints(value['fingerprints'])


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(',', ':'),
                      allow_nan=False).encode('ascii')


class _Blob(ctypes.Structure):
    _fields_ = [('size', ctypes.c_ulong), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def _protect(data, root, *, decrypt=False):
    if os.name != 'nt':
        raise ReleaseError('windows_integrity_required')
    entropy = hashlib.sha256(('Learning_OS/offline-release/1\0'+os.path.normcase(str(root))).encode()).digest()
    data_buffer = ctypes.create_string_buffer(data)
    entropy_buffer = ctypes.create_string_buffer(entropy)
    source = _Blob(len(data), ctypes.cast(data_buffer, ctypes.POINTER(ctypes.c_ubyte)))
    extra = _Blob(len(entropy), ctypes.cast(entropy_buffer, ctypes.POINTER(ctypes.c_ubyte)))
    output = _Blob()
    library = ctypes.WinDLL('crypt32', use_last_error=True)
    method = library.CryptUnprotectData if decrypt else library.CryptProtectData
    method.argtypes = [ctypes.POINTER(_Blob), ctypes.c_void_p, ctypes.POINTER(_Blob),
                       ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(_Blob)]
    method.restype = ctypes.c_int
    free = ctypes.WinDLL('kernel32', use_last_error=True).LocalFree
    free.argtypes = [ctypes.c_void_p]
    free.restype = ctypes.c_void_p
    try:
        if not method(ctypes.byref(source), None, ctypes.byref(extra), None, None, 1,
                      ctypes.byref(output)):
            raise ReleaseError('release_integrity_failed')
        if not output.data or not 0 < output.size <= _MAX:
            raise ReleaseError('release_integrity_failed')
        return ctypes.string_at(output.data, output.size)
    finally:
        if output.data:
            ctypes.memset(output.data, 0, output.size)
            free(output.data)


def seal_metadata(metadata, root):
    """Protect strictly offline metadata. This function creates no authority."""
    try:
        root = _root(root)
        _validate(metadata, root)
        raw = _json(metadata)
        envelope = _json({'metadata': metadata, 'sha256': hashlib.sha256(raw).hexdigest()})
        if len(envelope) > _MAX // 2:
            raise ReleaseError('release_metadata_invalid')
        protected = _protect(envelope, root)
        # Bind every envelope byte as well as the decoded payload. DPAPI may
        # tolerate changes to unused header fields; do not tolerate them here.
        return _MAGIC + hashlib.sha256(protected).digest() + protected
    except ReleaseError:
        raise
    except (ValueError, TypeError, OSError, OverflowError):
        raise ReleaseError('release_metadata_invalid') from None


def unseal_metadata(blob, root):
    """Authenticate metadata before following any configuration file paths."""
    try:
        root = _root(root)
        if (type(blob) is not bytes or not len(_MAGIC) + 32 < len(blob) <= _MAX
                or not blob.startswith(_MAGIC)):
            raise ReleaseError('release_integrity_failed')
        checksum = blob[len(_MAGIC):len(_MAGIC) + 32]
        protected = blob[len(_MAGIC) + 32:]
        if not hmac.compare_digest(checksum, hashlib.sha256(protected).digest()):
            raise ReleaseError('release_integrity_failed')
        raw = _protect(protected, root, decrypt=True)
        envelope = json.loads(raw)
        if type(envelope) is not dict or set(envelope) != {'metadata', 'sha256'}:
            raise ReleaseError('release_integrity_failed')
        value = envelope['metadata']
        _validate(value, root)
        if (not _hash(envelope['sha256']) or not hmac.compare_digest(
                hashlib.sha256(_json(value)).hexdigest(), envelope['sha256'])
                or _json(envelope) != raw):
            raise ReleaseError('release_integrity_failed')
        return value
    except ReleaseError:
        raise
    except (ValueError, TypeError, KeyError, UnicodeError, OSError, OverflowError):
        raise ReleaseError('release_integrity_failed') from None


def open_metadata(blob, root, current_fingerprints):
    """Verify metadata only. Caller must verify evidence and current inventory."""
    _fingerprints(current_fingerprints)
    value=unseal_metadata(blob,root)
    if value['fingerprints']!=current_fingerprints:
        raise ReleaseError('release_integrity_failed')
    return value
