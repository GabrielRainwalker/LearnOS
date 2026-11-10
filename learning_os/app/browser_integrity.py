"""Bind the installed Edge engine/resources, not only its top-level loader.

Only the explicit installed Edge Application tree is selected. No browser user
profile, registry credential store or provider profile is searched or opened.
"""
import re
from pathlib import Path

RUNTIME_SUFFIXES={'.exe','.dll','.pak','.bin','.dat','.json','.manifest','.sig','.sccd','.xml'}
_PRIVATE={'.hermes','profiles','.aws','.learning-os-gate-b','.learning-os-m7-accounting'}


def browser_runtime_roots(executable):
    path=Path(executable)
    if (not path.is_absolute() or str(path).startswith(('\\\\','//')) or '..' in path.parts
            or any(part.lower() in _PRIVATE for part in path.parts)
            or path.name.lower()!='msedge.exe' or path.parent.name.lower()!='application'
            or path.parent.parent.name.lower()!='edge'):
        raise ValueError('browser_installation_refused')
    if any(p.is_symlink() or p.is_junction() for p in (path,*path.parents)):
        raise ValueError('browser_installation_link_refused')
    root=path.parent
    if not path.is_file():raise ValueError('browser_installation_incomplete')
    selected=[];versions=[]
    for entry in sorted(root.iterdir()):
        # Installer-generated metrics are not executable runtime or resources.
        if entry.name=='SetupMetrics':continue
        if entry.is_dir() or entry.suffix.lower() in RUNTIME_SUFFIXES:
            if entry.is_symlink() or entry.is_junction():raise ValueError('browser_installation_link_refused')
            if entry.is_dir():
                for child in entry.rglob('*'):
                    if child.is_symlink() or child.is_junction():raise ValueError('browser_installation_link_refused')
            selected.append(entry.name)
        if entry.is_dir() and re.fullmatch(r'\d+\.\d+\.\d+\.\d+',entry.name):
            if not (entry/'msedge.dll').is_file():raise ValueError('browser_installation_incomplete')
            versions.append(entry.name)
    if not versions:raise ValueError('browser_installation_incomplete')
    return root,selected


def runtime_digest(executable,*,tree=None):
    if tree is None:
        from learning_os.surface.certification import digest_tree
        tree=digest_tree
    root,selected=browser_runtime_roots(executable)
    return tree(root,RUNTIME_SUFFIXES,directories=selected)
