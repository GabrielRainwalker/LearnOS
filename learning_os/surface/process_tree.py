"""Windows process ownership for OFFLINE certification children only.

Assign a waiting child before releasing its stdin barrier. A Job owns every
descendant, including isolated Hermes/forwarder processes, before tests start.
"""
import ctypes as c
from ctypes import wintypes as w
import time
import subprocess


class BasicLimits(c.Structure):
    _fields_ = [('process_time', c.c_int64), ('job_time', c.c_int64), ('flags', w.DWORD),
        ('min_ws', c.c_size_t), ('max_ws', c.c_size_t), ('active', w.DWORD),
        ('affinity', c.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]


class ExtendedLimits(c.Structure):
    _fields_ = [('basic', BasicLimits), ('io', c.c_uint64 * 6),
        ('process_memory', c.c_size_t), ('job_memory', c.c_size_t),
        ('peak_process', c.c_size_t), ('peak_job', c.c_size_t)]


class Job:
    def __init__(self):
        self.api = c.WinDLL('kernel32', use_last_error=True)
        for name, args, result in (
            ('CreateJobObjectW', [c.c_void_p, w.LPCWSTR], w.HANDLE),
            ('SetInformationJobObject', [w.HANDLE, c.c_int, c.c_void_p, w.DWORD], w.BOOL),
            ('AssignProcessToJobObject', [w.HANDLE, w.HANDLE], w.BOOL),
            ('QueryInformationJobObject', [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.c_void_p], w.BOOL),
            ('TerminateJobObject', [w.HANDLE, w.UINT], w.BOOL),
            ('OpenProcess', [w.DWORD, w.BOOL, w.DWORD], w.HANDLE),
            ('WaitForSingleObject', [w.HANDLE, w.DWORD], w.DWORD),
            ('CloseHandle', [w.HANDLE], w.BOOL)):
            function = getattr(self.api, name)
            function.argtypes, function.restype = args, result
        self.handle = self.api.CreateJobObjectW(None, None)
        self.members = {}
        if not self.handle:
            raise c.WinError(c.get_last_error())
        limits = ExtendedLimits()
        limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if not self.api.SetInformationJobObject(self.handle, 9, c.byref(limits), c.sizeof(limits)):
            error = c.get_last_error()
            self.close()
            raise c.WinError(error)

    def assign(self, process):
        if not self.api.AssignProcessToJobObject(self.handle, int(process._handle)):
            raise c.WinError(c.get_last_error())
        self.capture()

    def capture(self):
        for pid in self.pids():
            if pid not in self.members:
                handle = self.api.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
                if handle:
                    self.members[pid] = handle
                elif c.get_last_error() != 87:
                    raise c.WinError(c.get_last_error())

    def pids(self):
        # Return all members, not a racy parent-PID ancestry scan.
        class Members(c.Structure):
            _fields_ = [('assigned', w.DWORD), ('count', w.DWORD), ('ids', c.c_size_t * 1024)]
        members = Members()
        if not self.api.QueryInformationJobObject(self.handle, 3, c.byref(members), c.sizeof(members), None):
            raise c.WinError(c.get_last_error())
        if members.count > 1024:
            raise RuntimeError('certification_process_inventory_overflow')
        return list(members.ids[:members.count])

    def terminate(self):
        self.capture()
        if not self.api.TerminateJobObject(self.handle, 124):
            raise c.WinError(c.get_last_error())

    def join(self, timeout=15):
        deadline = time.monotonic() + timeout
        while self.pids():
            self.capture()
            if time.monotonic() >= deadline:
                raise RuntimeError('certification_descendants_not_reaped')
            time.sleep(.02)
        for handle in self.members.values():
            remaining = max(0, int((deadline-time.monotonic())*1000))
            if self.api.WaitForSingleObject(handle, remaining) != 0:
                raise RuntimeError('certification_process_handle_not_signalled')

    def close(self):
        for handle in self.members.values():
            self.api.CloseHandle(handle)
        self.members.clear()
        if self.handle:
            self.api.CloseHandle(self.handle)
            self.handle = None


def file_owners(path):
    """Restart Manager ownership probe; use only synthetic certification files."""
    class Unique(c.Structure):
        _fields_ = [('pid', w.DWORD), ('started', w.FILETIME)]
    class Info(c.Structure):
        _fields_ = [('process', Unique), ('app', w.WCHAR * 256), ('service', w.WCHAR * 64),
            ('kind', c.c_int), ('status', w.ULONG), ('session', w.DWORD), ('restartable', w.BOOL)]
    api = c.WinDLL('Rstrtmgr')
    session, key = w.DWORD(), c.create_unicode_buffer(33)
    if api.RmStartSession(c.byref(session), 0, key):
        raise RuntimeError('resource_owner_probe_failed')
    try:
        files = (w.LPCWSTR * 1)(str(path))
        if api.RmRegisterResources(session, 1, files, 0, None, 0, None):
            raise RuntimeError('resource_owner_probe_failed')
        needed, count, reasons = w.UINT(), w.UINT(), w.DWORD()
        code = api.RmGetList(session, c.byref(needed), c.byref(count), None, c.byref(reasons))
        if code == 0: return []
        if code != 234 or needed.value > 1024:
            raise RuntimeError('resource_owner_probe_failed')
        items = (Info * needed.value)()
        count.value = needed.value
        if api.RmGetList(session, c.byref(needed), c.byref(count), items, c.byref(reasons)):
            raise RuntimeError('resource_owner_probe_failed')
        return [items[i].process.pid for i in range(count.value)]
    finally:
        api.RmEndSession(session)


def owned_run(command, *, input, capture_output=True, text=True, encoding='utf-8', env=None, cwd=None, timeout):
    """Existing worker/forwarder invocation with full Windows child ownership.

    Both entrypoints wait for stdin EOF before interpreting the payload, so Job
    assignment precedes all work/dispatch. Arguments never contain credentials.
    """
    job=Job()
    child=None
    try:
        child=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                               text=text,encoding=encoding,env=env,cwd=cwd)
        job.assign(child)
        try:
            stdout,stderr=child.communicate(input,timeout=timeout)
        except subprocess.TimeoutExpired:
            job.terminate()
            child.communicate(timeout=15)
            job.join()
            raise
        job.join()
        return subprocess.CompletedProcess(command,child.returncode,stdout,stderr)
    finally:
        try:
            if job.pids(): job.terminate()
            job.join()
        finally:
            job.close()
            if child:
                if child.poll() is None: child.kill()
                child.wait(15)
                for stream in (child.stdin,child.stdout,child.stderr):
                    if stream and not stream.closed: stream.close()
                child._handle.Close()
