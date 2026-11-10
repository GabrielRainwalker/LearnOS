"""The existing owned Edge coordinator, with durable restart proof for navigation."""
import ctypes as c
from ctypes import wintypes as w
from learning_os.surface.browser_owner import SessionBrowserCoordinator


def process_stamp(pid):
    api=c.WinDLL('kernel32',use_last_error=True)
    api.OpenProcess.argtypes=[w.DWORD,w.BOOL,w.DWORD];api.OpenProcess.restype=w.HANDLE
    api.WaitForSingleObject.argtypes=[w.HANDLE,w.DWORD];api.WaitForSingleObject.restype=w.DWORD
    api.GetProcessTimes.argtypes=[w.HANDLE,*[c.POINTER(w.FILETIME)]*4];api.GetProcessTimes.restype=w.BOOL
    api.CloseHandle.argtypes=[w.HANDLE];api.CloseHandle.restype=w.BOOL
    handle=api.OpenProcess(0x100000|0x1000,False,pid)
    if not handle:
        if c.get_last_error()==87:return None
        raise RuntimeError('owner_process_probe_failed')
    try:
        status=api.WaitForSingleObject(handle,0)
        if status==0:return None
        if status!=258:raise RuntimeError('owner_process_probe_failed')
        times=[w.FILETIME() for _ in range(4)]
        if not api.GetProcessTimes(handle,*[c.byref(t) for t in times]):raise RuntimeError('owner_process_probe_failed')
        return (times[0].dwHighDateTime<<32)|times[0].dwLowDateTime
    finally:api.CloseHandle(handle)


def verify_previous_owner(status,records):
    if status!='open' or not isinstance(records,list) or not records:
        raise RuntimeError('previous_context_closure_uncertain')
    for record in records:
        if (not isinstance(record,dict) or set(record)!={'pid','created'}
                or type(record['pid']) is not int or record['pid']<=0 or type(record['created']) is not int):
            raise RuntimeError('previous_context_closure_uncertain')
        if process_stamp(record['pid'])==record['created']:
            raise RuntimeError('previous_context_still_alive')


class CatalogBrowserCoordinator(SessionBrowserCoordinator):
    def _open(self):
        session=self.surface.session
        session.prepare_view();session.owner_opening()
        self.surface.render_catalog_page()
        super()._open()
        self.owner.job.capture()
        records=[{'pid':pid,'created':stamp} for pid in self.owner.job.members
                 if (stamp:=process_stamp(pid)) is not None]
        if not records:raise RuntimeError('owner_process_inventory_empty')
        session.owner_opened(records)

    def start(self):
        self._open();self.thread.start();return self

    def close(self):
        super().close()
        if self.owner and self.owner.closed:self.surface.session.owner_closed()
