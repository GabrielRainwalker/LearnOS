"""Synthetic process/SQLite ownership fixture, never an agent implementation."""
import subprocess
import sys
import tempfile
from pathlib import Path

if __name__ == '__main__':
    code = "import sqlite3,sys,time; d=sqlite3.connect(sys.argv[1]); d.execute('CREATE TABLE t(x)'); d.execute('BEGIN IMMEDIATE'); print('READY',flush=True); time.sleep(25); d.close()"
    with subprocess.Popen([sys.executable, '-B', '-c', code, str(Path(tempfile.gettempdir())/'owner.db')],
                          stdout=subprocess.PIPE, text=True) as child:
        print(child.stdout.readline().strip(), flush=True)
        child.wait()
