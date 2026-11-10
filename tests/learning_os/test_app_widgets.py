"""Actual Windows Tk widgets, isolated profiles, no mocked GUI toolkit."""
import tempfile
import threading
import tkinter as tk
import unittest
from pathlib import Path
from unittest.mock import patch
from learning_os.app import desktop
from learning_os.app.profiles import propose_profile,create_profile
from learning_os.app.tasks import with_status,StartupCancelled


class DesktopWidgetTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='learning-os-widget-test-');self.addCleanup(self.temp.cleanup)
        self.root=tk.Tk();self.root.withdraw();self.addCleanup(self.root.destroy)
        self.base=Path(self.temp.name)
        self.errors=[]

    def choose(self,action):
        def interact():
            windows=[w for w in self.root.winfo_children() if isinstance(w,tk.Toplevel)]
            try:
                self.assertEqual(len(windows),1);window=windows[0];window.withdraw()
                action(window)
            except BaseException as error:
                self.errors.append(error)
                for window in windows:window.destroy()
        self.root.after(100,interact)
        with patch.object(desktop,'PROJECT',self.base):result=desktop.choose_profile(self.root)
        if self.errors:raise self.errors[0]
        return result

    def buttons(self,window):
        return {w.cget('text'):w for child in window.winfo_children()
                for w in (child,*child.winfo_children()) if isinstance(w,tk.Button)}

    def test_actual_profile_menu_exposes_supported_actions_and_safe_cancel(self):
        def cancel(window):
            buttons=self.buttons(window)
            self.assertTrue({'Retomar','Adicionar material local','Revisar relações entre fontes',
                             'Criar prática derivada','Cancelar'}.issubset(buttons))
            buttons['Cancelar'].invoke()
        self.assertIsNone(self.choose(cancel))
        self.assertFalse((self.base/'.learning-os-app-state').exists())

    def test_actual_profile_menu_resumes_only_the_selected_owned_profile(self):
        proposal=propose_profile(self.base/'.learning-os-app-state','Synthetic offline profile')
        folder=create_profile(proposal,proposal.confirmation,schema_version=5)
        before=(folder/'learning-os.sqlite3').read_bytes()
        def resume(window):
            listing=next(w for w in window.winfo_children() if isinstance(w,tk.Listbox))
            self.assertEqual(listing.size(),1);listing.selection_set(0)
            self.buttons(window)['Retomar'].invoke()
        self.assertEqual(self.choose(resume),('resume',folder,False))
        self.assertEqual((folder/'learning-os.sqlite3').read_bytes(),before)

    def test_actual_progress_cancel_joins_readonly_work_before_returning(self):
        release=threading.Event();finished=threading.Event()
        def read():
            try:
                if not release.wait(5):raise RuntimeError('test_cancel_not_delivered')
                return object()
            finally:finished.set()
        def cancel():
            windows=[w for w in self.root.winfo_children() if isinstance(w,tk.Toplevel)]
            try:
                self.assertEqual(len(windows),1);windows[0].withdraw()
                button=next(w for w in windows[0].winfo_children() if isinstance(w,tk.Button))
                button.invoke()
            except BaseException as error:self.errors.append(error)
            finally:release.set()
        self.root.after(100,cancel)
        with self.assertRaises(StartupCancelled):with_status(self.root,read)
        self.assertTrue(finished.is_set());self.assertEqual(self.errors,[])
        self.assertFalse(any(t.name=='learning-os-startup-verifier' for t in threading.enumerate()))


if __name__=='__main__':unittest.main()
