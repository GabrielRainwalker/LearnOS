"""Private numeric diagnostics only; never admission, persisted evidence or UI data."""
import time
from contextlib import contextmanager


@contextmanager
def measure(values, name):
    start = time.perf_counter()
    try:
        yield
    finally:
        values[name] = values.get(name, 0.0) + time.perf_counter() - start
