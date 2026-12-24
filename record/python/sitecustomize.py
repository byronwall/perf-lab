"""Loads the perf-lab recorder, then the sitecustomize that this file hides, if there is one."""
import os
import sys

_here = os.path.dirname(os.path.abspath(__file__))


def _next():
    from importlib.machinery import PathFinder
    from importlib.util import module_from_spec
    spec = PathFinder.find_spec('sitecustomize', [p for p in sys.path if os.path.abspath(p or '.') != _here])
    if spec is None or spec.loader is None:
        return
    module = module_from_spec(spec)
    sys.modules['sitecustomize'] = module
    spec.loader.exec_module(module)


# Python starts these helpers for itself. They do no work of the app.
if os.environ.get('PERF_LAB_OUT') and not any('multiprocessing.resource_tracker' in a for a in sys.orig_argv):
    try:
        import perf_lab_record
        perf_lab_record.install()
    except Exception as e:  # never stop the app
        sys.stderr.write(f'perf-lab: the recorder did not start: {e!r}\n')
_next()
