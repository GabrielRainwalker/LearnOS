"""Bounded local text-layer extraction; purchased text is never a repository fixture."""
import hashlib
import io
import json
import re
from pathlib import Path

PDF_SHA = 'ebaeb55187479a268fe8c5172f639fd5ebbcb6377137f5a4327af4a746b7b5ed'
TEXT_SHA = 'db7c82c573012079de120c1b7e39b794e358f83bff2e2fb02bbb748e93e7a774'
CONFIG = {'extractor': 'pypdf', 'version': '6.10.0', 'mode': 'plain',
          'normalization': 'none', 'offset_unit': 'unicode_characters', 'end': 'exclusive'}


class ImportFailure(ValueError):
    pass


def _selected_path(path):
    path = Path(path)
    if (not path.is_absolute() or path.suffix.lower() != '.pdf' or '..' in path.parts
            or any(p.is_symlink() or p.is_junction() for p in (path,*path.parents))):
        raise ImportFailure('source_path_refused')
    if str(path).startswith('\\\\') or any(p.lower() in {'.hermes', 'profiles', '.learning-os-gate-b',
            '.aws','.ssh','.codex','.learning-os-m7-accounting'} for p in path.parts):
        raise ImportFailure('source_path_refused')
    return path


def selected_identity(path):
    """Bounded identity preview for an explicitly selected trusted local PDF."""
    path=_selected_path(path)
    with path.open('rb') as stream:raw=stream.read(20*1024*1024+1)
    if len(raw)>20*1024*1024 or not raw.startswith(b'%PDF-'):
        raise ImportFailure('source_document_refused')
    return hashlib.sha256(raw).hexdigest()


def read_source(path, expected=PDF_SHA):
    path=_selected_path(path)
    if type(expected) is not str or not re.fullmatch('[a-f0-9]{64}',expected):
        raise ImportFailure('source_identity_mismatch')
    with path.open('rb') as stream:
        raw = stream.read(20*1024*1024+1)
    if len(raw) > 20*1024*1024 or hashlib.sha256(raw).hexdigest() != expected:
        raise ImportFailure('source_identity_mismatch')
    return raw


def extract(raw, *, expected=PDF_SHA, page=25, canonical=True):
    import pypdf
    if pypdf.__version__ != CONFIG['version']:
        raise ImportFailure('extractor_version_mismatch')
    if len(raw) > 20*1024*1024 or hashlib.sha256(raw).hexdigest() != expected:
        raise ImportFailure('source_identity_mismatch')
    try:
        reader = pypdf.PdfReader(io.BytesIO(raw), strict=True)
        if reader.is_encrypted or not 1 <= page <= len(reader.pages) <= 256:
            raise ImportFailure('unsupported_pdf')
        root = reader.trailer['/Root']
        opening=root.get('/OpenAction')
        if opening is not None: opening=opening.get_object()
        if ('/AA' in root or (opening is not None and (not isinstance(opening,dict)
                or opening.get('/S')!='/GoTo' or set(opening)-{'/S','/D'}))
                or any(k in root.get('/Names', {}) for k in ('/JavaScript','/EmbeddedFiles'))):
            raise ImportFailure('active_pdf_refused')
        selected = reader.pages[page-1]
        if '/AA' in selected: raise ImportFailure('active_pdf_refused')
        text = selected.extract_text(extraction_mode='plain')
        if not text or len(text) > 100000 or '\ufffd' in text:
            raise ImportFailure('extract_incomplete')
        digest = hashlib.sha256(text.encode()).hexdigest()
        if canonical and (expected != PDF_SHA or page != 25 or digest != TEXT_SHA):
            raise ImportFailure('extraction_mismatch')
        return {'source_sha256': expected, 'filename': 'Kiselev_Systematic_Course_of_Arithmetic.pdf', 'pdf_page': page,
                'printed_page': reader.page_labels[page-1], 'page_count': len(reader.pages),
                'bytes': len(raw), 'extractor': CONFIG, 'page_text_sha256': digest,
                'text': text, 'span': [338,471] if canonical else [0,len(text)]}
    except ImportFailure: raise
    except Exception:
        raise ImportFailure('unsupported_pdf') from None


def process(path, poppler):
    """One owned subprocess; clean environment, no provider, bounded processing.

    This is process/resource containment of pinned local tools, not a native-code
    exploit sandbox. Only the exact user-authorized document is admitted.
    """
    return _process(path,poppler,PDF_SHA,25,True)


def process_selected(path,poppler,expected,page):
    """One explicitly selected text-layer page, never bulk/OCR/auto approval.

    The user must identify a trusted local document hash before native parsing.
    Resource containment is not a sandbox against malicious native PDF exploits.
    """
    if type(page) is not int or not 1<=page<=256:raise ImportFailure('unsupported_pdf')
    return _process(path,poppler,expected,page,False)


def _process(path,poppler,expected,page,canonical):
    import subprocess
    import sys
    import tempfile
    from learning_os.surface.process_tree import Job
    from learning_os.surface.session import isolated_env
    source = Path(path)
    read_source(source,expected)  # validate BEFORE resolving/parsing/rendering
    source=source.resolve()
    with tempfile.TemporaryDirectory(prefix='learning-os-pdf-') as scratch:
        job = Job(); child = None
        try:
            from learning_os.surface.process_tree import ExtendedLimits
            import ctypes
            limits=ExtendedLimits()
            limits.basic.flags=0x2000 | 0x200 | 0x8  # kill on close, job memory, active processes
            limits.basic.active=4
            limits.job_memory=512*1024*1024
            if not job.api.SetInformationJobObject(job.handle,9,ctypes.byref(limits),ctypes.sizeof(limits)):
                raise ImportFailure('pdf_resource_boundary_failed')
            child = subprocess.Popen([sys.executable, '-I', '-B', '-X', 'utf8', str(Path(__file__).resolve())],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                text=True, encoding='utf-8', cwd=scratch, env=isolated_env(scratch))
            job.assign(child)
            stdout, stderr = child.communicate(json.dumps({'path':str(source),'poppler':str(Path(poppler).resolve()),'scratch':scratch,
                'expected':expected,'page':page,'canonical':canonical})+'\n',timeout=45)
            job.join()
            if child.returncode:
                error=ImportFailure('pdf_processing_failed')
                try:error.diagnostics=json.loads(stderr)
                except ValueError:error.diagnostics={'stage':'pdf_child','exit_code':child.returncode}
                raise error
            metadata = json.loads(stdout)
            image = (Path(scratch)/'page.png').read_bytes()
            if len(image)>4*1024*1024: raise ImportFailure('preview_too_large')
            return metadata, image
        except subprocess.TimeoutExpired:
            raise ImportFailure('pdf_processing_timeout') from None
        finally:
            if job.pids(): job.terminate()
            job.join(); job.close()
            if child:
                child.wait(15)
                for stream in (child.stdin,child.stdout,child.stderr):
                    if stream and not stream.closed: stream.close()
                child._handle.Close()


if __name__ == '__main__':
    import subprocess
    import sys
    try:
        spec = json.loads(sys.stdin.readline())  # Job assignment precedes stdin release.
        def audit(event,args):
            if event.startswith('socket.') or event in ('os.system','os.exec','os.posix_spawn'):
                raise PermissionError('pdf_network_or_execution_denied')
            if event=='subprocess.Popen' and Path(args[0]).resolve()!=Path(spec['poppler']).resolve():
                raise PermissionError('pdf_execution_denied')
            if event=='open' and not isinstance(args[0],int):
                p=Path(args[0]).resolve()
                if p!=Path(spec['path']).resolve() and not p.is_relative_to(Path(spec['scratch']).resolve()) and not p.is_relative_to(Path(sys.base_prefix).resolve()):
                    raise PermissionError('pdf_file_denied')
        sys.addaudithook(audit)
        raw = read_source(spec['path'],spec['expected'])
        metadata = extract(raw,expected=spec['expected'],page=spec['page'],canonical=spec['canonical'])
        if not spec['canonical']:metadata['filename']=Path(spec['path']).name
        # Render a snapshot of the validated bytes, not a racy reopen of original.
        staged = Path(spec['scratch'])/'source.pdf'
        staged.write_bytes(raw)
        result = subprocess.run([spec['poppler'],'-f',str(spec['page']),'-l',str(spec['page']),'-singlefile','-scale-to','1600','-png',str(staged),str(Path(spec['scratch'])/'page')],
            executable=spec['poppler'],capture_output=True,timeout=25)
        if result.returncode: raise ImportFailure('preview_failed')
        print(json.dumps(metadata,ensure_ascii=False))
    except Exception as error:
        import traceback
        print(json.dumps({'stage':'pdf_child','type':type(error).__name__,
            'frames':[{'file':Path(f.filename).name,'line':f.lineno,'function':f.name} for f in traceback.extract_tb(error.__traceback__)]}),file=sys.stderr)
        raise SystemExit(1)
