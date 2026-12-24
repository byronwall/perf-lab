"""Names what only you know. Without a recorder every call runs your code and does nothing else, so it can stay in the program.

    with perf_lab.root('nightly totals', shop=4):     one thing somebody waits for that is not an HTTP request
        with perf_lab.span('render page'):            a named part: its time, waits and saving show under this name
            perf_lab.note(cache='miss', rows=1204)    facts that explain why the slow ones differ
    perf_lab.named(threading.Lock(), 'price cache')   a name for a lock, semaphore or pool

`root` and `span` are also decorators, and work across an `await`.
"""
import contextvars
import sys
from contextlib import contextmanager

__all__ = ['span', 'root', 'note', 'usable', 'named', 'handoff', 'recording']


def _recorder():
    r = sys.modules.get('perf_lab_record')
    return r if r and r.installed[0] else None


def recording():
    """True while a recorder is loaded."""
    return _recorder() is not None


@contextmanager
def span(name, **facts):
    """A named part."""
    R = _recorder()
    if not R:
        yield
        return
    node, where, t0 = R.touch(R.state(), R.now()), R.here(), R.now()
    try:
        yield
    except BaseException:
        facts['failed'] = 1
        raise
    finally:
        R.spans.append((name, where, node, t0, R.now(), facts))


@contextmanager
def root(name, **facts):
    """One thing somebody waits for: a job, a message, a build step."""
    R = _recorder()
    if not R:
        yield
        return
    ts = R.state()
    outer = ts.root
    if not ts.running:
        R.begin(ts, R.node(R.ENTRY, 'thread', R.now(), -1, -1, R.CMD, -1), R.CMD, R.now())
    i = R.split_root(ts, 'job', name, 'job')
    if i is None:
        yield
        return
    R.roots[i].attrs.update(facts)
    token = R.ROOT.set(i)
    failed = True
    try:
        yield
        failed = False
    finally:
        R.ROOT.reset(token)
        R.end_root(R.state(), i, outer, failed)


def note(**facts):
    """Facts about this request. They explain why the slow ones differ."""
    R = _recorder()
    r = R.here() if R else -1
    if R and r != R.CMD and R.roots[r]:
        R.roots[r].attrs.update(facts)


def usable():
    """The result is usable now. What follows in this request no longer counts as waiting."""
    R = _recorder()
    if R and R.here() != R.CMD:
        R.close_root(R.here())


def named(thing, name):
    """Names a lock, a semaphore or an executor, and returns it."""
    R = _recorder()
    if R:
        i = getattr(thing, '_res', None)
        if i is None and isinstance(thing, R.Lock):
            i = thing._res = R.resource_at('lock', thing._label, 1, thing._site)
        res = R.note_of(thing) if i is None else None
        i = res.id if res is not None else i
        if i is not None:
            R.resources[i][0] = name
    return thing


def handoff():
    """Work that waits in a queue of your own. Call it where the work is added. The function it returns runs the work later, for the request that added it."""
    context = contextvars.copy_context()
    R = _recorder()
    if not R:
        return lambda fn: context.copy().run(fn)
    for_root = R.here()

    def run(fn):
        ts = R.state()
        if not ts.running:
            R.begin(ts, R.node(R.ENTRY, 'thread', R.now(), -1, -1, R.CMD, -1), R.CMD, R.now())
        outer, t = ts.root, R.now()
        before = ts.node
        R.stop(ts, t)
        R.begin(ts, R.node(R.TICK, 'job', t, before, -1, for_root, R.stack(sys._getframe(1))), for_root, t)
        try:
            return context.copy().run(fn)
        finally:
            t = R.now()
            before = ts.node
            R.stop(ts, t)
            R.begin(ts, R.node(R.TICK, 'after the job', t, before, -1, outer, -1), outer, t)
    return run
