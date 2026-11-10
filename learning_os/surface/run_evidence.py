"""Write-once offline evidence. Files are evidence, never activation authority.

Each run owns a new directory. A crash leaves an unsealed, invalid run. There is
no mutable 'latest passed' file and no report import that mints a runtime permit.
This detects replacement/corruption; it does not defend against a malicious
administrator rewriting both the trusted application and its evidence.
"""
import hashlib
import json
import re
import uuid
from pathlib import Path
from learning_os.surface.offline_stages import validate_stage


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def safe_path(root,name):
    relative=Path(name)
    if relative.anchor or '..' in relative.parts or ':' in str(name) or '\\' in str(name):
        raise ValueError('artifact_path_invalid')
    path=root/relative
    if path.resolve()!=path.absolute() or any(p.is_symlink() or p.is_junction() for p in (root,*path.parents)):
        raise ValueError('artifact_link_refused')
    return path


def validate_records(specs,records,identity):
    if [s['name'] for s in specs]!=[r.get('name') for r in records]:
        raise RuntimeError('run_inventory_incomplete')
    for spec,record in zip(specs,records):
        if spec.get('run_id')!=identity:
            raise ValueError('run_identity_mismatch')
        validate_stage(spec,record)


class RunEvidence:
    def __init__(self,root,fingerprints,specs,*,scope):
        names=[s['name'] for s in specs]
        ids=[i for s in specs for i in s.get('expected',[])]
        if (len(set(names))!=len(names) or len(set(ids))!=len(ids)
                or any(not re.fullmatch('[a-zA-Z0-9_-]+',n) for n in names)):
            raise ValueError('run_inventory_duplicate_or_invalid')
        self.identity=uuid.uuid4().hex
        self.path=Path(root).absolute()/self.identity
        self.path.mkdir(parents=True,exist_ok=False)
        self.fingerprints=fingerprints
        self.scope=scope
        binding=hashlib.sha256(json.dumps(fingerprints,sort_keys=True).encode()).hexdigest()
        self.specs=[{**s,'run_id':self.identity,'snapshot':binding} for s in specs]
        self.write('plan.json',{'run_id':self.identity,'scope':scope,'fingerprints':fingerprints,'stages':self.specs})
        (self.path/'stages').mkdir()

    def write(self,name,value):
        if (self.path/'complete.json').exists():raise ValueError('run_already_sealed')
        path=safe_path(self.path,name)
        # Exclusive create, including reports and manifests: no replacement.
        with path.open('x',encoding='utf-8',newline='\n') as stream:
            json.dump(value,stream,indent=2,ensure_ascii=True);stream.write('\n')
            stream.flush()
            import os
            os.fsync(stream.fileno())

    def check_records(self,records):
        validate_records(self.specs,records,self.identity)

    def finish(self,records,details):
        self.check_records(records)
        if details.get('final_fingerprints',self.fingerprints)!=self.fingerprints:
            raise ValueError('run_final_fingerprint_mismatch')
        for record in records:
            if read(self.path/'stages'/(record['name']+'.json'))!=record:
                raise ValueError('run_stage_report_mismatch')
        forbidden={'run_id','scope','fingerprints','stages','focused_passed','full_certification',
            'live_activation_permitted','real_state_activation_permitted','fourth_grant_permitted'}
        if forbidden.intersection(details):raise ValueError('run_authority_fields_refused')
        report={**details,'run_id':self.identity,'scope':self.scope,'fingerprints':self.fingerprints,
            'stages':records,'focused_passed':True,'full_certification':False,
            'live_activation_permitted':False,'real_state_activation_permitted':False,'fourth_grant_permitted':False}
        self.write('report.json',report)
        names=['plan.json','report.json',*['stages/'+s['name']+'.json' for s in self.specs]]
        manifest={'run_id':self.identity,'files':{n:digest(safe_path(self.path,n)) for n in names}}
        self.write('manifest.json',manifest)
        self.write('complete.json',{'run_id':self.identity,'manifest_sha256':digest(self.path/'manifest.json')})
        verify_run(self.path)
        return report


def verify_run(path):
    """Independent closed inventory, byte hashes, child identity and relationships."""
    path=Path(path).absolute()
    if not re.fullmatch('[a-f0-9]{32}',path.name):raise ValueError('run_directory_invalid')
    seal=read(safe_path(path,'complete.json'))
    if seal.get('run_id')!=path.name or seal.get('manifest_sha256')!=digest(path/'manifest.json'):
        raise ValueError('run_seal_mismatch')
    manifest=read(path/'manifest.json')
    if manifest.get('run_id')!=path.name or not isinstance(manifest.get('files'),dict):
        raise ValueError('run_manifest_invalid')
    actual={p.relative_to(path).as_posix() for p in path.rglob('*') if p.is_file()}
    if actual!=set(manifest['files'])|{'manifest.json','complete.json'}:
        raise ValueError('run_artifact_inventory_mismatch')
    for name,expected in manifest['files'].items():
        if digest(safe_path(path,name))!=expected:raise ValueError('run_artifact_hash_mismatch')
    plan=read(path/'plan.json');report=read(path/'report.json')
    if (plan.get('run_id')!=path.name or report.get('run_id')!=path.name
            or report.get('scope')!=plan.get('scope') or report.get('fingerprints')!=plan.get('fingerprints')
            or report.get('final_fingerprints',plan['fingerprints'])!=plan['fingerprints']
            or report.get('focused_passed') is not True or report.get('full_certification') is not False
            or any(report.get(k) is not False for k in ('live_activation_permitted',
                'real_state_activation_permitted','fourth_grant_permitted'))):
        raise ValueError('run_report_plan_mismatch')
    names={'plan.json','report.json',*['stages/'+s['name']+'.json' for s in plan['stages']]}
    if set(manifest['files'])!=names:raise ValueError('run_plan_inventory_mismatch')
    binding=hashlib.sha256(json.dumps(plan['fingerprints'],sort_keys=True).encode()).hexdigest()
    if any(s.get('snapshot')!=binding for s in plan['stages']):raise ValueError('run_plan_snapshot_mismatch')
    validate_records(plan['stages'],report['stages'],path.name)
    for record in report['stages']:
        if read(path/'stages'/(record['name']+'.json'))!=record:raise ValueError('run_stage_report_mismatch')
    return report
