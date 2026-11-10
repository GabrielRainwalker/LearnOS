"""Owned Edge lifetime; only verified process release can produce closure proof."""
import json
import queue
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from learning_os.harness.session_lifecycle import _ClosureProof
from learning_os.surface.process_tree import Job
from learning_os.surface.projection import PROJECT
from learning_os.surface.session import isolated_env


def isolated_browser_env(home):
    """Give Windows browser path discovery distinct disposable known folders.

    Hermes keeps its existing environment. Collapsing the browser's profile,
    local/roaming application data and temporary data into one directory made
    Edge intermittently refuse its non-default DevTools profile. All folders
    here remain children of this owner's exclusive temporary directory.
    """
    root=Path(home).resolve();user=root/'user'
    env=isolated_env(root)
    folders={'USERPROFILE':user,'HOME':user,'APPDATA':user/'AppData'/'Roaming',
             'LOCALAPPDATA':user/'AppData'/'Local','TEMP':root/'temp','TMP':root/'temp'}
    for key,path in folders.items():
        path.mkdir(parents=True,exist_ok=True);env[key]=str(path)
    return env


def owned_process_roles(pids,home):
    """Failure-only metadata for Job members. Never retain command lines.

    The query is restricted to owned Node/Edge PIDs; provider/worker processes
    are in different Jobs and cannot enter this inventory. Unknown labels are
    discarded. This probe cannot turn a failed close into a closure proof.
    """
    if type(pids) is not list or not all(type(pid) is int and pid>0 for pid in pids):
        raise ValueError('owned_process_probe_refused')
    if not pids:return []
    import os
    command="$wanted=@("+','.join(map(str,pids))+"); "+r"""
$wanted | ForEach-Object { Get-CimInstance Win32_Process -Filter ('ProcessId='+$_) } |
ForEach-Object {
 $role='browser_or_owner'; if($_.CommandLine -match '--type=([A-Za-z-]+)'){$role=$Matches[1]}
 if($role -notin @('browser_or_owner','crashpad-handler','gpu-process','renderer','utility','watcher')){$role='other'}
 $image=$_.Name; if($image -notin @('node.exe','msedge.exe','msedge_proxy.exe','crashpad_handler.exe')){$image='other'}
 [pscustomobject]@{pid=[int]$_.ProcessId;parent=[int]$_.ParentProcessId;image=$image;role=$role}
} | ConvertTo-Json -Compress
"""
    executable=Path(os.environ['SystemRoot'])/'System32/WindowsPowerShell/v1.0/powershell.exe'
    result=subprocess.run([str(executable),'-NoProfile','-NonInteractive','-Command',command],
        capture_output=True,text=True,encoding='utf-8',env=isolated_env(home),cwd=home,timeout=5)
    if result.returncode:raise RuntimeError('owned_process_probe_failed')
    value=json.loads(result.stdout) if result.stdout.strip() else []
    if isinstance(value,dict):value=[value]
    if (type(value) is not list or any(type(row) is not dict or set(row)!={'pid','parent','image','role'}
            or type(row['pid']) is not int or row['pid'] not in pids
            or type(row['parent']) is not int or row['parent']<0
            or row['image'] not in ('node.exe','msedge.exe','msedge_proxy.exe','crashpad_handler.exe','other')
            or row['role'] not in ('browser_or_owner','crashpad-handler','gpu-process','renderer','utility','watcher','other')
            for row in value)):
        raise ValueError('owned_process_probe_refused')
    return value


def closure_diagnostic(error):
    import traceback
    value={'type':type(error).__name__,
        'frames':[{'file':Path(f.filename).name,'line':f.lineno,'function':f.name} for f in traceback.extract_tb(error.__traceback__)],
        'winerror':getattr(error,'winerror',None),'errno':getattr(error,'errno',None)}
    if isinstance(error,BaseExceptionGroup):value['children']=[closure_diagnostic(e) for e in error.exceptions]
    return value


class BrowserOwner:
    def __init__(self, node, node_modules, browser, url, owner_token, *, headless=False, _driver=None, _extra=None):
        startup_started=time.perf_counter()
        self.job=Job()
        self.home=tempfile.TemporaryDirectory(prefix='learning-os-owned-browser-')
        self.child=None
        self.events=queue.Queue()
        self.closed=False
        self.evidence={}
        self.cleanup_failure=None
        self.protocol_stage='starting'
        script=PROJECT/'learning_os/surface/owned_browser.cjs'
        if _driver is not None:
            script=Path(_driver).resolve()
            if script not in (PROJECT/'tests/learning_os/session_browser_driver.cjs',PROJECT/'tests/learning_os/ingestion_browser_driver.cjs',PROJECT/'tests/learning_os/exercise_catalog_driver.cjs',PROJECT/'tests/learning_os/source_intake_driver.cjs'):
                self.job.close();self.home.cleanup()
                raise RuntimeError('browser_driver_not_authorized')
        spec={'url':url,'owner':owner_token,'nodeModules':str(node_modules),
              'browser':str(browser),'headless':headless,**(_extra or {})}
        try:
            self.child=subprocess.Popen([str(node),str(script)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,text=True,encoding='utf-8',cwd=self.home.name,env=isolated_browser_env(self.home.name))
            self.job.assign(self.child)
            # Reader threads never log exception text, page text or model output.
            self.readers=[threading.Thread(target=self._read,args=(self.child.stdout,True),daemon=True),
                          threading.Thread(target=self._read,args=(self.child.stderr,False),daemon=True)]
            for reader in self.readers: reader.start()
            self.child.stdin.write('RUN\n'+json.dumps(spec)+'\n');self.child.stdin.flush()
            self.wait_event('ready',30)
        except BaseException as primary:
            self._capture_failure(primary,'startup_seconds',startup_started)
            try:self._dispose_hard()
            except BaseException as cleanup:raise BaseExceptionGroup('browser_start_and_cleanup_failed',[primary,cleanup])
            raise

    def _read(self, stream, events):
        for line in stream:
            if events:
                try: value=json.loads(line)
                except ValueError: value={'event':'protocol_error'}
                self.events.put(value)
            elif line.strip() in ('owned_browser:command_received','owned_browser:closing','owned_browser:closed',
                                  'owned_browser:closing_context','owned_browser:closing_browser',
                                  *('owned_browser:startup_'+stage for stage in ('launch','context','page','navigation','render')),
                                  *('owned_browser:startup_error_'+stage for stage in ('launch','context','page','navigation','render'))):
                self.protocol_stage=line.strip().split(':')[1]
        if events:self.events.put({'event':'eof'})

    def wait_event(self, expected, timeout=15):
        try:
            if expected!='ready':value=self.events.get(timeout=timeout)
            else:
                deadline=time.monotonic()+timeout
                while True:
                    remaining=deadline-time.monotonic()
                    if remaining<=0:raise queue.Empty
                    try:value=self.events.get(timeout=min(.05,remaining));break
                    except queue.Empty:
                        # Retain handles while short-lived browser children are
                        # alive; a crash before readiness must remain diagnosable.
                        self.job.capture()
        except queue.Empty:
            error=RuntimeError('browser_owner_timeout')
            error.diagnostics={'stage':self.protocol_stage,'expected':expected,'root_exit':self.child.poll()}
            raise error from None
        if not isinstance(value,dict) or value.get('event')!=expected:
            error=RuntimeError('browser_owner_protocol')
            error.diagnostics={k:value[k] for k in ('event','check','type') if isinstance(value,dict) and k in value}
            if isinstance(value,dict) and value.get('stage') in ('launch','context','page','navigation','render'):
                error.diagnostics['stage']=value['stage']
            raise error
        return value

    def send(self, command):
        # Production script accepts only close; test driver accepts fixed actions.
        self.child.stdin.write(command+'\n');self.child.stdin.flush()

    def _capture_failure(self,primary,metric,started):
        """OS facts for this owned Job only; no command line or process memory."""
        details=dict(getattr(primary,'diagnostics',{}) or {})
        details[metric]=round(time.perf_counter()-started,6)
        try:
            import ctypes
            from ctypes import wintypes
            details['owner_pid']=self.child.pid if self.child else None
            details['owned_pids_before_cleanup']=self.job.pids()
            details['signalled_members']=[pid for pid,handle in self.job.members.items()
                if self.job.api.WaitForSingleObject(handle,0)==0]
            query=self.job.api.GetExitCodeProcess
            query.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)];query.restype=wintypes.BOOL
            exits=[]
            for pid in self.job.members:
                handle=self.job.api.OpenProcess(0x1000,False,pid)
                if not handle:continue
                try:
                    code=wintypes.DWORD()
                    if query(handle,ctypes.byref(code)):exits.append({'pid':pid,'exit_code':code.value})
                finally:self.job.api.CloseHandle(handle)
            details['owned_exit_codes']=exits
            details['owned_process_roles']=owned_process_roles(details['owned_pids_before_cleanup'],self.home.name)
        except Exception:details['process_probe_failed']=True
        primary.diagnostics=details

    def close_verified(self, token):
        if self.closed: raise RuntimeError('browser_closure_already_consumed')
        closure_started=time.perf_counter()
        # Include delayed OS-service file handles in the existing 15s closure
        # budget. Never certify a context whose scratch files remain locked.
        self._release_deadline=time.monotonic()+15
        try:
            # Capture Edge descendants WHILE ALIVE. An empty Job PID list after
            # Node/browser exit can precede final kernel/file-handle release.
            # Waiting only for Node's handle misses that interval on Windows.
            self.job.capture()
            captured=list(self.job.members)
            self.send('close')
            self.wait_event('closed',15)
            self.child.wait(15)
            if self.child.returncode!=0: raise RuntimeError('browser_owner_exit')
            self.job.join()
            self.evidence={'root_exit':self.child.returncode,'remaining_pids':self.job.pids(),
                           'normal_close_ack':True,'handles_released':False,'captured_pids':captured}
            self._release()
            self.evidence['handles_released']=True
            self.evidence['closure_seconds']=round(time.perf_counter()-closure_started,6)
            return _ClosureProof(token)
        except BaseException as primary:
            # Capture only owned process IDs and fixed lifecycle state before
            # hard cleanup, never command lines, page data or exception values.
            self._capture_failure(primary,'closure_seconds',closure_started)
            try:self._dispose_hard()
            except BaseException as cleanup:raise BaseExceptionGroup('browser_close_and_cleanup_failed',[primary,cleanup])
            raise

    def _release(self):
        self.job.close()
        for reader in getattr(self,'readers',[]):reader.join(15)
        if any(r.is_alive() for r in getattr(self,'readers',[])):raise RuntimeError('browser_pipe_not_drained')
        if self.child:
            for stream in (self.child.stdin,self.child.stdout,self.child.stderr):
                if stream and not stream.closed:
                    try:stream.close()
                    except OSError as error:
                        import errno
                        if (stream is not self.child.stdin or self.child.poll() is None
                                or error.errno not in (errno.EPIPE,errno.EINVAL)):raise
            self.child._handle.Close()
        self._cleanup_home(getattr(self,'_release_deadline',time.monotonic()+15))
        self.closed=True

    def _cleanup_home(self,deadline):
        while True:
            try:self.home.cleanup();return
            except OSError as error:
                from learning_os.surface.process_tree import file_owners
                path=Path(error.filename).resolve() if error.filename else None
                try:owners=file_owners(path) if path and path.is_relative_to(Path(self.home.name).resolve()) else None
                except Exception:owners=None
                self.cleanup_failure={'type':type(error).__name__,'winerror':getattr(error,'winerror',None),
                                      'file':path.name if path else None,'owners':owners}
                if (getattr(error,'winerror',None)!=32 or owners is None
                        or time.monotonic()>=deadline):raise
                # Edge can delegate a component download to Windows BITS. Its
                # service handle is outside the Job, even after all Edge handles
                # signal. Wait for real release; do not kill services or ignore
                # cleanup. A persistent/unknown lock still denies closure proof.
                time.sleep(min(.05,max(0,deadline-time.monotonic())))

    def dispose(self):
        if self.closed:return
        # Orderly disposal cancels browser-owned asynchronous work. Hard kill is
        # reserved for failure; it must not be the normal test/app shutdown path.
        if self.child and self.child.poll() is None:
            self.close_verified('disposal-only')
            return
        self._dispose_hard()

    def _dispose_hard(self):
        if self.closed:return
        if self.job.handle:
            if self.job.pids():self.job.terminate()
            self.job.join()
        if self.child:self.child.wait(15)
        self._release()


class SessionBrowserCoordinator:
    def __init__(self, surface, paths, *, headless=False, driver=None, extra=None):
        self.surface=surface
        self.paths=paths
        self.headless=headless
        self.driver=driver
        self.extra=extra
        self.pending=queue.Queue()
        self.owner=None
        self.failures=[]
        self.diagnostics=[]
        self.proofs=[]
        self.stopping=threading.Event()
        self.transitioning=threading.Event()
        self.thread=threading.Thread(target=self._run,daemon=True)
        surface.session.on_source_close=lambda *operation:self.pending.put(operation)

    def _open(self):
        self.owner=BrowserOwner(self.paths.browser_node,self.paths.browser_node_modules,self.paths.browser_executable,
            self.surface.url,self.surface.owner_token,headless=self.headless,_driver=self.driver,_extra=self.extra)

    def start(self):
        state=self.surface.session.harness.state(self.surface.session.session_id)
        if state['phase']=='Input' and not state['stopped']:
            self.surface.session.harness.reopen_input(self.surface.session.session_id)
        self._open()
        self.thread.start()
        return self

    def _run(self):
        while not self.stopping.is_set():
            try: operation=self.pending.get(timeout=.1)
            except queue.Empty:continue
            identity,kind,token=operation
            self.transitioning.set()
            try:
                # Source revocation was durably committed by operate() first.
                proof=self.owner.close_verified(token)
                self.proofs.append(self.owner.evidence)
                self.surface.rotate_capability()
                self.surface.session.browser_closed(identity,kind,proof)
                if not self.stopping.is_set():self._open()
            except Exception as error:
                self.diagnostics.append({**closure_diagnostic(error),
                    'cleanup':getattr(self.owner,'cleanup_failure',None),'protocol':getattr(error,'diagnostics',None)})
                self.failures.append('browser_closure_failed')
                # No proof or new context on uncertainty; source stays revoked.
            finally:self.transitioning.clear()

    def is_running(self):
        if self.transitioning.is_set() or not self.pending.empty():return True
        return bool(self.owner and not self.owner.closed and self.owner.child.poll() is None)

    def close(self):
        self.stopping.set()
        self.thread.join(45)
        if self.thread.is_alive():raise RuntimeError('browser_coordinator_not_drained')
        if self.owner:self.owner.dispose()
        self.surface.session.on_source_close=None
