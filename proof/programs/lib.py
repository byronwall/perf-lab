"""The Python twin of lib.mjs."""
import atexit
import sys
import time
from contextlib import contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[2] / 'sdk/python'))
import perfly  # noqa: E402

own = []
atexit.register(lambda: [print('own', name, f'{ms:.2f}') for name, ms in own])


@contextmanager
def job(name):
    with perfly.root(name):
        t = time.perf_counter()
        yield
        own.append((name, (time.perf_counter() - t) * 1000))
