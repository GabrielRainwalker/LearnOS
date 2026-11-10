"""Responsive attended startup while read-only byte verification completes.

Cancellation discards the result; it never abandons a verifier thread or starts
learner state/runtime from an unfinished check. No safety deadline is shortened.
"""
import threading


class StartupCancelled(Exception):
    pass


class ReadTask:
    def __init__(self,read):
        self.done=threading.Event();self.cancelled=False;self.value=None;self.error=None
        def work():
            try:self.value=read()
            except BaseException as error:self.error=error
            finally:self.done.set()
        self.thread=threading.Thread(target=work,name='learning-os-startup-verifier',daemon=False)
        self.thread.start()

    def cancel(self):self.cancelled=True

    def collect(self):
        if not self.done.is_set():raise RuntimeError('startup_verification_not_finished')
        self.thread.join()
        if self.error is not None:raise self.error
        if self.cancelled:
            self.value=None
            raise StartupCancelled()
        return self.value


def with_status(parent,read,title='Verificando a versão offline'):
    import tkinter as tk
    from tkinter import ttk
    window=tk.Toplevel(parent);window.title('Learning_OS · '+title);window.geometry('600x190')
    window.resizable(False,False)
    label=tk.Label(window,text='Verificando os bytes da aplicação e das dependências.\n'
        'A primeira leitura pode ser mais lenta. Nenhuma sessão é iniciada durante esta verificação.',wraplength=550)
    label.pack(pady=18)
    bar=ttk.Progressbar(window,mode='indeterminate',length=500);bar.pack();bar.start(15)
    task=ReadTask(read)
    def cancel():
        task.cancel();button.configure(state='disabled')
        label.configure(text='Cancelando. Aguardando o verificador liberar seus recursos.\nNenhuma sessão será aberta.')
    button=tk.Button(window,text='Cancelar abertura',command=cancel);button.pack(pady=12)
    window.protocol('WM_DELETE_WINDOW',cancel)
    def poll():
        if task.done.is_set():bar.stop();window.destroy()
        else:window.after(100,poll)
    window.after(100,poll)
    parent.wait_window(window)
    # Unexpected parent destruction cannot permit an unjoined verifier or an
    # unverified continuation. Preserve its original failure if it also failed.
    if not task.done.is_set():task.cancel();task.thread.join()
    return task.collect()
