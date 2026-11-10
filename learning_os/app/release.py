"""Offline release issuance after fresh execution; ordinary startup rehashes it.

The seal conveys no provider, grant, credential, code execution or migration
capability. Diagnostic JSON alone cannot issue a release. Same-user arbitrary
trusted-code modification is outside this local integrity boundary.
"""
import hashlib
import json
import os
import re
import time
import uuid
from pathlib import Path
from types import SimpleNamespace

from learning_os.app.release_seal import seal_metadata, unseal_metadata, ReleaseError, CAPABILITIES, _root
from learning_os.surface.certification import fingerprints
from learning_os.surface.projection import PROJECT
from learning_os.surface.run_evidence import verify_run, digest

ARGUMENTS = ('core_python','hermes_source','hermes_python','hermes_site_packages',
             'browser_node','browser_node_modules','browser_executable','source_pdf','poppler')
_FRESH = object()
_OPENED = object()


def _hash(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=True,separators=(',',':')).encode()).hexdigest()


def configuration(args):
    values = {}
    for name in ARGUMENTS:
        path = Path(getattr(args,name))
        if (not path.is_absolute() or '..' in path.parts or str(path).startswith(('\\\\','//'))
                or any(part.lower() in ('.hermes','profiles','.aws','.learning-os-gate-b',
                    '.learning-os-m7-accounting') for part in path.parts)
                or any(p.is_symlink() or p.is_junction() for p in (path,*path.parents))):
            raise ReleaseError('release_configuration_refused')
        values[name] = str(path)
    return {'schema':1,'mode':'offline-synthetic-only','arguments':values,'capabilities':dict(CAPABILITIES)}


def current_fingerprints(args):
    from learning_os.surface.m7_readiness import financial_configuration
    from learning_os.surface.m7_pricing import digest as finance_digest
    config=configuration(args)
    return {**fingerprints(args),'m7_financial_configuration':finance_digest(financial_configuration()),
            'release_configuration':_hash(config)}


def _inventory(specs):
    return [{k:s[k] for k in ('name','kind','module','modules','expected') if k in s} for s in specs]


class _FreshReleaseCertificate:
    def __init__(self): raise ReleaseError('fresh_release_execution_required')


class ReleaseAuthority:
    def __init__(self): raise ReleaseError('sealed_release_required')

    def verify(self):
        if getattr(self,'_proof',None) is not _OPENED:
            raise ReleaseError('sealed_release_required')
        if current_fingerprints(self.args) != self.fingerprints:
            raise ReleaseError('release_snapshot_changed')


def _executed_certificate(path,args,fp):
    """Internal completion hook; only the fresh certifier calls this function."""
    certificate=object.__new__(_FreshReleaseCertificate)
    certificate._proof=_FRESH;certificate.consumed=False
    certificate.path=Path(path);certificate.fingerprints=fp;certificate.config=configuration(args)
    return certificate


def _check_report(path,args,fp):
    from learning_os.app.certification import specs
    report=verify_run(path)
    planned=specs(args)
    actual=json.loads((path/'plan.json').read_bytes())['stages']
    test_count=sum(len(r['telemetry']['tests']) for r in report['stages'])+8
    browser_count=126+sum(r.get('result',{}).get('browser_checks',0) for r in report['stages'][:-2])
    if (report['scope']!='offline-windows-workspace-release'
            or report['fingerprints']!=fp or _inventory(actual)!=_inventory(planned)
            or report.get('offline_application_passed') is not True
            or report.get('all_prior_mandatory_tests_executed') is not True
            or report.get('model_input_isolation')!='passed' or report.get('learner_output_isolation')!='passed'
            or report.get('python_tests',0)<957 or report.get('browser_renderer_checks',0)<1149
            or report.get('completed_stages')!=len(planned) or report.get('python_tests')!=test_count
            or report.get('browser_renderer_checks')!=browser_count
            or report.get('real_kimi_calls')!=0 or report.get('real_profile_access') is not False
            or report.get('new_real_grants')!=0 or report.get('real_transport_enabled') is not False
            or report.get('real_learner_state_migrated') is not False or report.get('full_v1_acceptance') is not False
            or any(report.get(k)!=0 for k in ('failures','errors','skips','timeouts','cleanup_errors'))):
        raise ReleaseError('release_acceptance_incomplete')
    return _inventory(planned)


def _write(path,value,binary=False):
    with path.open('xb') as stream:
        stream.write(value if binary else json.dumps(value,sort_keys=True,ensure_ascii=True).encode()+b'\n')
        stream.flush();os.fsync(stream.fileno())


def issue_release(certificate,args):
    if (type(certificate) is not _FreshReleaseCertificate
            or getattr(certificate,'_proof',None) is not _FRESH
            or getattr(certificate,'consumed',True) is not False):
        raise ReleaseError('fresh_release_execution_required')
    root=_root(PROJECT)
    if (certificate.path.parent!=root/'docs/setup/learning-os-v1-runs'
            or not re.fullmatch('[a-f0-9]{32}',certificate.path.name)):
        raise ReleaseError('release_run_path_invalid')
    fp=current_fingerprints(args)
    if fp!=certificate.fingerprints or configuration(args)!=certificate.config:
        raise ReleaseError('release_snapshot_changed')
    inventory=_check_report(certificate.path,args,fp)
    certificate.consumed=True
    destination=root/'.learning-os-release';destination.mkdir(exist_ok=True)
    _root(destination)
    identity=uuid.uuid4().hex;folder=destination/identity;folder.mkdir(exist_ok=False)
    acceptance={'schema':1,'configuration':certificate.config,'inventory':inventory}
    _write(folder/'acceptance.json',acceptance)
    metadata={'schema':1,'scope':'offline-release-metadata','release_id':identity,'root':str(root),
        'fingerprints':fp,'run_id':certificate.path.name,'run_manifest_sha256':digest(certificate.path/'manifest.json'),
        'acceptance_sha256':digest(folder/'acceptance.json'),'issued_at':int(time.time()),'capabilities':dict(CAPABILITIES)}
    _write(folder/'release.bin',seal_metadata(metadata,root),binary=True)
    # A failed candidate must never displace an existing published release.
    authority=_open_release(identity)
    pointer=destination/(identity+'.current.json');_write(pointer,{'release_id':identity})
    os.replace(pointer,destination/'current.json')
    if authority.release_id!=identity:raise ReleaseError('release_publication_failed')
    return authority


def _read(path,limit):
    if any(p.is_symlink() or p.is_junction() for p in (path,*path.parents)):
        raise ReleaseError('release_artifact_path_refused')
    with path.open('rb') as stream:data=stream.read(limit+1)
    if len(data)>limit:raise ReleaseError('release_artifact_too_large')
    return data


def load_release():
    """Full byte verification at normal startup; never executes test suites."""
    try:
        root=_root(PROJECT);destination=root/'.learning-os-release'
        pointer=json.loads(_read(destination/'current.json',256))
        if (type(pointer) is not dict or set(pointer)!={'release_id'}
                or type(pointer['release_id']) is not str or not re.fullmatch('[a-f0-9]{32}',pointer['release_id'])):
            raise ReleaseError('release_pointer_invalid')
        return _open_release(pointer['release_id'])
    except ReleaseError:
        raise
    except (OSError,ValueError,TypeError,KeyError,AttributeError,RuntimeError):
        raise ReleaseError('offline_release_unavailable_or_changed') from None


def _open_release(identity):
    try:
        if type(identity) is not str or not re.fullmatch('[a-f0-9]{32}',identity):
            raise ReleaseError('release_pointer_invalid')
        root=_root(PROJECT);folder=root/'.learning-os-release'/identity
        # Authenticate the seal and raw acceptance bytes BEFORE following any
        # runtime/configuration path. Untrusted JSON may not select files to hash.
        metadata=unseal_metadata(_read(folder/'release.bin',32768),root)
        raw=_read(folder/'acceptance.json',512000)
        if metadata['release_id']!=folder.name or metadata['acceptance_sha256']!=hashlib.sha256(raw).hexdigest():
            raise ReleaseError('release_acceptance_changed')
        acceptance=json.loads(raw)
        if type(acceptance) is not dict or set(acceptance)!={'schema','configuration','inventory'} or acceptance['schema']!=1:
            raise ReleaseError('release_acceptance_invalid')
        config=acceptance['configuration']
        if type(config) is not dict or set(config)!={'schema','mode','arguments','capabilities'}:
            raise ReleaseError('release_configuration_refused')
        if type(config['arguments']) is not dict or set(config['arguments'])!=set(ARGUMENTS):
            raise ReleaseError('release_configuration_refused')
        args=SimpleNamespace(**{k:Path(v) for k,v in config['arguments'].items()},
            ingestion=True,complete_session=True,mock_scenario='normal',app_release=True,
            enable_offline_surface=False,report=None,state_directory=None)
        if configuration(args)!=config:raise ReleaseError('release_configuration_refused')
        fp=current_fingerprints(args)
        if fp!=metadata['fingerprints']:raise ReleaseError('release_snapshot_changed')
        run=root/'docs/setup/learning-os-v1-runs'/metadata['run_id']
        if digest(run/'manifest.json')!=metadata['run_manifest_sha256']:
            raise ReleaseError('release_evidence_changed')
        if _check_report(run,args,fp)!=acceptance['inventory']:
            raise ReleaseError('release_inventory_changed')
        authority=object.__new__(ReleaseAuthority);authority._proof=_OPENED
        authority.fingerprints=fp;authority.args=args;authority.release_id=folder.name
        return authority
    except ReleaseError:
        raise
    except (OSError,ValueError,TypeError,KeyError,AttributeError,RuntimeError):
        raise ReleaseError('offline_release_unavailable_or_changed') from None
