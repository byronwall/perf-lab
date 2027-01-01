"""The Python recorder of perfly: a stock Python 3.11 to 3.15 program, standard library only.

It writes one `ProcessFile` (see src/recording.ts) to $PERFLY_OUT/proc-<pid>.json. How it maps Python to that format:

- One run of an asyncio Handle is one run. A task that wakes is a `reaction`: init is the moment it began to wait, trigger is the
  future it waited for, and that future's settler is the run that finished it.
- On a thread without a loop, a blocking call ends the run and starts a node (io, timer or reaction) whose run is the code after the
  call. So the thread waits; it does not work. On a loop's thread the same call blocks everyone, so the run goes on and a span says
  what blocked it.
- A sample has two parts: the CPU the thread used since the sample before, and the rest, under a last frame named OFF_CPU.

Rows of numbers go to flat arrays: they cost little, and the garbage collector does not have to visit them.
"""
import time
BEFORE = time.process_time_ns() // 1000  # CPU time of Python's own start; what comes now, until START, is the recorder's
import _thread
import atexit
import contextvars
import functools
import gc
import itertools
import os
import stat
import sys
import threading
from array import array
from weakref import ref as weakref

import perfly_cores
import perfly_disk
import perfly_vars

clock = time.perf_counter_ns
_sleep = time.sleep
OFF = min((time.time_ns() - clock() for _ in range(5)))  # turns the clock into nanoseconds since the epoch
if sys.platform == 'darwin':  # the sampler needs it. In a busy program its thread would get the GIL for each step of the import only after 5 ms.
    try:
        import ctypes  # noqa: F401
    except ImportError:
        pass
START = (clock() + OFF) // 1000
perfly_cores.start(START, BEFORE)
OUT = os.environ.get('PERFLY_OUT', '')
VARS = bool(os.environ.get('PERFLY_HEAP'))  # read what the module variables hold
# The process that no recorded process started. Node and Python name a root to their child, and Python leaves its pid too, for the
# children that get no root. Node leaves a mark for its children, also for one that it starts with spawnSync. After an exec the pid is the same, and so is the program.
PID = os.getpid()
PARENT = os.getppid()  # now, because it can end first
FIRST = not os.environ.get('PERFLY_ROOT') and 'PERFLY_CHILD' not in os.environ and os.environ.setdefault('PERFLY_FIRST', str(PID)) == str(PID)
SAMPLE_S = float(os.environ.get('PERFLY_SAMPLE_MS') or 5) / 1000
MAX_NODES = int(os.environ.get('PERFLY_MAX_NODES') or 2_000_000)
SWITCHES = """PYTHONOPTIMIZE PYTHONDEBUG PYTHONINSPECT PYTHONUNBUFFERED PYTHONVERBOSE PYTHONCASEOK PYTHONDONTWRITEBYTECODE PYTHONHASHSEED PYTHONINTMAXSTRDIGITS PYTHONIOENCODING
PYTHONNOUSERSITE PYTHONFAULTHANDLER PYTHONTRACEMALLOC PYTHONPROFILEIMPORTTIME PYTHONASYNCIODEBUG PYTHONMALLOC PYTHONMALLOCSTATS PYTHONCOERCECLOCALE PYTHONDEVMODE PYTHONUTF8 PYTHONSAFEPATH
PYTHONWARNDEFAULTENCODING PYTHONNODEBUGRANGES PYTHONPERFSUPPORT PYTHON_PERF_JIT_SUPPORT PYTHON_CPU_COUNT PYTHON_FROZEN_MODULES PYTHON_COLORS PYTHON_BASIC_REPL PYTHON_DISABLE_REMOTE_DEBUG
PYTHON_GIL PYTHON_THREAD_INHERIT_CONTEXT PYTHON_CONTEXT_AWARE_WARNINGS PYTHON_JIT PYTHON_TLBC PYTHONWARNINGS PYTHONPATH PYTHONHOME PYTHONPLATLIBDIR PYTHONPYCACHEPREFIX PYTHONUSERBASE
PYTHONBREAKPOINT PYTHONSTARTUP PYTHONEXECUTABLE""".split()
X_SWITCHES = """dev utf8 faulthandler showrefcount showalloccount tracemalloc int_max_str_digits importtime pycache_prefix warn_default_encoding no_debug_ranges frozen_modules perf perf_jit cpu_count
gil tlbc thread_inherit_context context_aware_warnings disable_remote_debug disable-remote-debug lazy_imports""".split()
WORDS = 'on off true false yes no default random ignore error always once utf8 utf-8 warn debug malloc malloc_debug pymalloc pymalloc_debug mimalloc mimalloc_debug'.split()


def note_settings():
    """What changes the speed of the same code. A variable can hold a path or a secret, so only the switches that Python documents are read, and a value is kept only when it is a
    number or a known word. Any other value leaves its name and a mark of 24 bits, which tells two values apart and does not give them back. `by`: the runtime and its flags."""
    marks, settings = {}, {}

    def value(name, v):
        if v.isascii() and v.isdigit() and len(v) < 10 or v.lower() in WORDS:
            return v
        h = 0x811c9dc5
        for b in os.fsencode(v):
            h = (h ^ b) * 0x01000193 & 0xffffffff
        marks[name] = f'{h >> 24 ^ h & 0xffffff:06x}'
        return '(not stored)'
    here = os.path.dirname(os.path.abspath(__file__))
    for k in SWITCHES:
        v = os.environ.get(k, '')
        if k == 'PYTHONPATH':
            v = os.pathsep.join(p for p in v.split(os.pathsep) if os.path.abspath(p) != here)
        if v:
            settings[k] = value(k, v)
    by = [f'Python {sys.version.split()[0]}', *(['-' + 'O' * sys.flags.optimize] if sys.flags.optimize else []),
          *(f'-X {k}' if v is True else f'-X {k}={value(f"-X {k}", v)}' for k, v in sys._xoptions.items() if k in X_SWITCHES)]
    return {'by': ' '.join(by), 'settings': settings, 'marks': marks}


NOTED = note_settings()
MIN_WAIT = 100  # microseconds: a shorter blocking call stays part of the run
OFF_CPU = '(off CPU)'
HEADER = 'x-perfly-root'
CMD = -2  # the root of the whole command, until something needs its index
HERE = os.path.abspath(__file__)
OURS = os.path.join(os.path.dirname(HERE), 'perfly_')  # each file of the recorder
STD = os.path.dirname(os.path.abspath(os.__file__)) + os.sep

ENTRY, REACTION, TIMER, IO, TICK = range(5)
KINDS = ('entry', 'reaction', 'timer', 'io', 'tick')
# The columns of `nodes`.
KIND, TYPE, INIT, CREATOR, TRIGGER, ROOTCOL, STACK, SETTLED, SETTLER, DELAY, IOCOL, DONE, HOLD = range(1, 14)
WIDTH = 14

ROOT = contextvars.ContextVar('perfly_root', default=CMD)
LABEL = contextvars.ContextVar('perfly_label', default=-1)  # what the current library call does: an io id

node_ids = itertools.count()
hold_ids = itertools.count()
stack_ids = itertools.count()
nodes = array('q')
fixes = array('q')   # node, column, value: what became known later
runs = array('q')    # node, thread, t0, t1, turn
holds = array('q')   # id, resource, root, request, grant, release, stack
pauses = []
readings = array('q')  # t, rss
ram = [None]           # gives the bytes in RAM
samples = array('q')  # thread, t, us, stack, off
ours = array('q')  # thread, t, us: CPU time of the recorder's looks at files, which is in no sample
spans = []
roots = []
resources = []       # [name or None, site, fallback name, kind, capacity]
open_holds = {}      # hold id -> [resource, entry]
strings = {}         # type names
ios = {}             # (kind, detail, pid of the child) -> id
stacks = {}          # (code id, instruction, ...) innermost first -> id
SKIP, STOP = object(), object()
codes = {}           # code id -> code, which keeps the id valid; SKIP for the recorder's own code, STOP where a stack ends
states = []
live = {}            # thread ident -> State
pend = {}            # id(handle) -> (node, root, settled, task info, reader)
readers = {}         # id(handle) -> Reader
infos = {}           # id(task) -> [began to wait, in node, created, creator, root]
hosts = {}           # address -> the name it was looked up by
children = {}        # pid -> (command, is python)
gaps = dict.fromkeys([
    'The time a request spent in the kernel before the server read it is not seen. `kernel_wait_max_us` on a root is its upper limit.',
    'Python does not say which thread holds the GIL. Time under the frame "(off CPU)" is a blocking call that the recorder does not know, a wait for the GIL, or a busy machine.',
    'Reads and writes of files are not recorded as I/O. How long they take shows only in the samples.',
])
parents = {}
messages = {'sent': [], 'got': []}  # [size:checksum, time, node, and for a sent one its pipe] of each message between processes; load.ts pairs them
cmd = {'index': None, 'parent': os.environ.get('PERFLY_ROOT', ''), 'first': -1, 'name': None}
lock = _thread.RLock()  # a garbage collection or a signal can enter the recorder again
dumped = False
tls = _thread._local()


def now():
    return (clock() + OFF) // 1000


def gap(text):
    gaps[text] = None


# ---------------------------------------------------------------- patches

patched = {}  # hook name -> [(object, attribute, original)]


def fail(hook, e):
    """A hook broke. Take it out, say so, and leave the app alone."""
    gap(f'{hook}: hook removed on Python {sys.version.split()[0]}: {type(e).__name__}: {e}')
    for obj, name, original in reversed(patched.pop(hook, [])):
        try:
            setattr(obj, name, original)
        except Exception:
            pass


def patch(hook, obj, name, make):
    original = getattr(obj, name)
    new = make(original)
    try:
        functools.update_wrapper(new, original)
        del new.__wrapped__
    except AttributeError:
        pass
    setattr(obj, name, new)
    patched.setdefault(hook, []).append((obj, name, original))


def attempt(hook, fn, *args):
    try:
        fn(*args)
    except Exception as e:
        fail(hook, e)


broken = set()


def safe(fn):
    """For a part of the recorder that runs inside a call of the app. If it fails once it does nothing from then on."""
    name = fn.__qualname__

    def call(*a, **k):
        if name in broken:
            return None
        try:
            return fn(*a, **k)
        except Exception as e:
            broken.add(name)
            gap(f'{name} of the recorder stopped: {type(e).__name__}: {e}')
    return call


notes = {}  # id(object) -> what the recorder knows of an object that takes no new attribute


def note_of(obj):
    try:
        return obj._perfly
    except AttributeError:
        return notes.get(id(obj))


def set_note(obj, value):
    try:
        obj._perfly = value
    except AttributeError:
        i = id(obj)
        value.keep = weakref(obj, lambda _: notes.pop(i, None))
        notes[i] = value


class Finder:
    """Runs a hook right after its module is imported, so the recorder itself imports nothing for the app."""

    def __init__(self, hooks):
        self.hooks = hooks

    def find_spec(self, name, path=None, target=None):
        hook = self.hooks.get(name)
        if hook is None:
            return None
        for finder in sys.meta_path:
            if finder is self or not hasattr(finder, 'find_spec'):
                continue
            spec = finder.find_spec(name, path, target)
            if spec is not None:
                break
        else:
            return None
        load = getattr(spec.loader, 'exec_module', None)
        if load is None:
            return spec
        loader = spec.loader
        shared = isinstance(loader, type) or not hasattr(loader, '__dict__')  # built-in and frozen modules have one loader for all

        def exec_module(module):
            if not shared:
                del loader.exec_module
            load(module)
            attempt(name, hook, module)
        if shared:
            spec.loader = Loader(loader, exec_module)
        else:
            loader.exec_module = exec_module
        return spec


class Loader:
    def __init__(self, loader, exec_module):
        self._loader, self.exec_module = loader, exec_module

    def create_module(self, spec):
        return self._loader.create_module(spec)

    def __getattr__(self, name):
        return getattr(self._loader, name)


# ---------------------------------------------------------------- state and rows

class State:
    """What one thread does now."""
    __slots__ = ('tid', 'ident', 'name', 'node', 'root', 'running', 't0', 'turn', 'loop', 'isloop', 'hide', 'linger', 'settled',
                 'settles', 'last', 'end', 'poll', 'busy', 'io', 'sampled', 'cpu', 'got', 'task', 'ending',
                 'ours', 'working', 'told')  # CPU ns of our looks at files: of all that are over, when the one that runs began or 0, and what the sampler knows of

    def __init__(self):
        self.ident = _thread.get_ident()
        thread = threading._active.get(self.ident)
        self.name = thread.name if thread else ''
        self.node = self.last = -1
        self.root = CMD
        self.running = self.isloop = self.hide = self.io = False
        self.t0 = self.end = self.poll = self.sampled = self.settled = 0
        self.turn = self.loop = self.ours = self.working = self.told = 0
        self.busy = (0, 0, 0)
        self.linger = None
        self.settles = {}
        self.cpu = self.got = None
        self.task = self  # what runs on it: a task of asyncio, another callback of its loop, or the thread itself. None: not known
        self.ending = False
        with lock:
            self.tid = len(states)
            states.append(self)
        live[self.ident] = self


def state():
    try:
        return tls.state
    except AttributeError:
        tls.state = s = State()
        return s


def text(s):
    return strings.setdefault(s, len(strings))  # a lost race only repeats an id, and dump() reads by id of the string kept


def io_id(kind, detail, pid=-1):
    """`pid`: the child of a wait. All waits for one child, for its end or for its next output, are one wait, not steps that could run together."""
    key = (kind, detail, pid)
    i = ios.get(key)
    if i is None:
        with lock:
            i = ios.setdefault(key, len(ios))
    return i


def node(kind, type_, init, creator, trigger, root, stack, settled=-1, settler=-1, delay=-1, io=-1, hold=-1):
    n = next(node_ids)
    if n - node_base[0] < MAX_NODES:
        t = strings.get(type_)
        if t is None:
            with lock:
                t = text(type_)
        nodes.extend((n, kind, t, init, creator, trigger, root, stack, settled, settler, delay, io, -1, hold))
    return n


node_base = [0]


def fix(n, column, value):
    fixes.extend((n, column, value))


def stack(f):
    key = []
    known = codes.get
    while f is not None and len(key) < 120:
        code = f.f_code
        i = id(code)
        have = known(i)
        if have is None:
            codes[i] = have = code if not code.co_filename.startswith(OURS) else SKIP
        if have is STOP:
            break
        if have is not SKIP:
            key += i, f.f_lasti
        f = f.f_back
    return stack_id(tuple(key))


def stack_id(key):
    s = stacks.get(key)
    return s if s is not None else stacks.setdefault(key, next(stack_ids))


def task_stack(task):
    """The awaits of a task that waits: its coroutine, what that awaits, and so on. Innermost first."""
    key = []
    c = task.get_coro()
    while c is not None and len(key) < 120:
        f = getattr(c, 'cr_frame', None)
        if f is not None:
            c = c.cr_await
        else:
            f = getattr(c, 'gi_frame', None) or getattr(c, 'ag_frame', None)
            if f is None:
                break
            c = getattr(c, 'gi_yieldfrom', None) or getattr(c, 'ag_await', None)
        code = f.f_code
        if code.co_filename != HERE:
            i = id(code)
            key += f.f_lasti, i  # turned round below
            if i not in codes:
                codes[i] = code
    key.reverse()
    return stack_id(tuple(key))


def touch(ts, t):
    """The node that runs on this thread. Code that a library runs right after a job still belongs to the job."""
    if ts.linger is not None:
        ts.linger[2] = t
    return ts.node


def flush(ts):
    if ts.linger is not None:
        n, t0, t1 = ts.linger
        runs.extend((n, ts.tid, t0, t1, ts.turn))
        ts.linger = None


def begin(ts, n, root, t):
    flush(ts)
    ts.node, ts.root, ts.t0, ts.running = n, root, t, True


def stop(ts, t):
    if ts.running:
        runs.extend((ts.node, ts.tid, ts.t0, t, ts.turn))
        ts.last, ts.end = ts.node, t
    ts.running = False


def here():
    """The root of the code that runs now."""
    r = ROOT.get()
    return r if r != CMD else state().root


def ref(r):
    """`pid:index`, which another process uses to name its parent."""
    if r == CMD:
        if cmd['index'] is None:
            with lock:
                if cmd['index'] is None:
                    cmd['index'] = len(roots)
                    roots.append(None)
        r = cmd['index']
    return f'{os.getpid()}:{r}'


class Root:
    __slots__ = ('kind', 'name', 't0', 't1', 'first', 'last', 'failed', 'attrs', 'scope', 'path', 'task')

    def __init__(self, kind, name, t0, first):
        self.kind, self.name, self.t0, self.first = kind, name, t0, first
        self.t1 = self.last = -1
        self.failed = False
        self.attrs = {}
        self.scope = self.path = self.task = None


def open_root(kind, name, t0, first, parent=None):
    if VARS and not roots:
        perfly_vars.looked[0] = 0  # the first event: what is in the variables before it is not its work
        attempt('variables', perfly_vars.look, now())
    if counting[0]:
        edge()
    r = Root(kind, name, t0, first)
    ts = state()
    r.task = ts.task if not ts.loop or task_info() is ts.task or not in_task() else r  # another one: a task that starts inside the step of its creator
    with lock:
        i = len(roots)
        roots.append(r)
    if parent:
        parents[i] = parent
    return i


@safe
def close_root(i, failed=False):
    r = roots[i]
    if r.t1 < 0:
        if counting[0]:
            edge()
        ts = state()
        r.t1 = now()
        r.last = touch(ts, r.t1)
        r.failed = r.failed or failed


def route(path):
    """A path without ids and without a query string."""
    out = []
    for part in path.split('?', 1)[0].split('/')[:12]:
        digits = sum(c in '0123456789' for c in part)
        is_id = part.isdigit() or (len(part) >= 8 and digits and all(c in '0123456789abcdefABCDEF-' for c in part)) or len(part) > 40
        out.append('{id}' if is_id else part)
    return '/'.join(out)


@safe
def split_root(ts, kind, name, type_, parent=None, t=None):
    """A request begins on a thread that already runs."""
    t = t or now()
    before = ts.node
    i = open_root(kind, name, t, -1, parent)  # first: it reads the lengths while this thread still counts as running
    stop(ts, t)
    n = node(ENTRY, type_, t, before, -1, i, stack(sys._getframe(2)))
    roots[i].first = n
    begin(ts, n, i, t)
    return i


@safe
def end_root(ts, i, root=CMD, failed=False):
    early = roots[i].t1 >= 0  # `usable()` ended it, and the code went on until now
    close_root(i, failed)
    t = now() if early else roots[i].t1
    if ts.running:
        before = ts.node
        stop(ts, t)
        begin(ts, node(TICK, 'after the request', t, before, -1, root, -1), root, t)


# ---------------------------------------------------------------- which event made a list longer

edge, counting = perfly_vars.edge, perfly_vars.on
late = [False]  # a callback of a loop that is not the work of an event ended, and the lengths were not read
running = set()  # the State of each thread that can run code of the program now. A loop also has `running` of its State: it is off between two callbacks


def whose():
    """A change counts for an event while it is open, and only in the task or thread in which it began."""
    if perfly_vars.strange[0]:
        return perfly_vars.UNSEEN
    now = [ts for ts in list(running) if ts.running or not ts.loop or ts.task is None or type(ts.task) is Handler]
    if len(now) > 1:
        return perfly_vars.BOTH
    if now and now[0].task is None:
        return perfly_vars.UNSEEN
    return now[0].root if now and mine(now[0]) and roots[now[0].root].t1 < 0 else perfly_vars.OTHER


def mine(ts):
    """Whether this thread is now in the task or thread in which its event began."""
    return ts.root != CMD and roots[ts.root].task is ts.task


perfly_vars.whose = whose


def awake(ts):
    """From now on this thread can run code of the program."""
    if counting[0]:
        edge()
    running.add(ts)


def asleep(ts):
    if counting[0]:
        edge()
    running.discard(ts)


def parked(fn):
    """A call in C that blocks its thread. Until it returns, what changes is the work of another one."""
    def call(*a, **k):
        ts = getattr(tls, 'state', None)
        if ts not in running or ts.loop and not ts.running:
            return fn(*a, **k)
        try:
            if counting[0]:
                edge()
            running.discard(ts)
            return fn(*a, **k)
        finally:
            if counting[0]:
                edge()
            running.add(ts)
    return call if VARS else fn


def initializer(fn):
    """Of a pool of threads: code of the program that is in no job."""
    def call(*a):
        ts = state()
        awake(ts)
        try:
            return fn(*a)
        finally:
            asleep(ts)
    return call


class Handler:
    """A signal handler of the program. It is not the work of the event that it interrupts."""
    __slots__ = ('fn',)

    def __init__(self, fn):
        self.fn = fn

    def __call__(self, signum, frame):
        ts = state()
        task, was = ts.task, ts in running
        try:
            awake(ts)
            ts.task = self
            return self.fn(signum, frame)
        except BaseException as e:
            perfly_vars.raised[0] = id(e)
            raise
        finally:
            if counting[0]:
                edge()
            ts.task = task
            if not was:
                running.discard(ts)


# ---------------------------------------------------------------- blocking calls

@safe
def waited(ts, t0, kind, type_, io=-1, settled=-1, settler=-1, settler_root=CMD, delay=-1, hold=-1, depth=2):
    """A call that blocked this thread from t0 until now has ended."""
    t1 = now()
    if t1 - t0 < MIN_WAIT:
        return
    what, io = (io, io_id(*io)) if io != -1 else (None, -1)
    f = sys._getframe(2)  # 1 is `safe`
    for _ in range(depth - 1):
        f = f.f_back or f  # Python itself may be the caller, as at exit
    root = here()
    if ts.loop:
        while f.f_back is not None and (f.f_code.co_filename.startswith(STD) or f.f_code.co_filename == HERE):
            f = f.f_back
        attrs = {'blocks_loop': 1, 'site': f'{f.f_code.co_filename}:{f.f_lineno}'}
        if what:
            attrs['kind'], attrs['detail'] = what[:2]
        if hold >= 0:
            attrs['hold'] = hold
        spans.append((type_, root, ts.node, t0, t1, attrs))
        return
    trigger = -1
    before = ts.node
    if settled >= t0:
        trigger = node(REACTION, type_, t0, before, -1, settler_root, -1, settled, settler)
        if root == CMD:  # a worker thread that took work from a queue works for whoever put it there
            root = settler_root
    n = node(kind, type_, t0, before, trigger, root, stack(f), delay=delay, io=io, hold=hold)
    if io >= 0:
        fix(n, DONE, t1)
    stop(ts, t0)
    begin(ts, n, root, t1)
    return n


def blocking(kind, type_, detail, parks=False):
    """Wrap a function that blocks its thread. `detail(args, kwargs)` says what it waits for. `parks`: see `parked`, but in the same call."""
    parks = parks and VARS

    def make(fn):
        plain = parked(fn) if parks else fn

        def call(*a, **k):
            try:
                ts = tls.state
            except AttributeError:
                return fn(*a, **k)
            if ts.hide or not ts.running:
                return plain(*a, **k)
            ts.hide = True
            ts.got = None
            t0 = (clock() + OFF) // 1000
            try:
                if parks:
                    if counting[0]:
                        edge()
                    running.discard(ts)
                return fn(*a, **k)
            finally:
                if parks:
                    if counting[0]:
                        edge()
                    running.add(ts)
                ts.hide = False
                try:
                    if (clock() + OFF) // 1000 - t0 >= MIN_WAIT:
                        what = detail(a, k)  # a text, or a text and the pid of the child that it waits for
                        n = waited(ts, t0, IO, type_, (kind, what) if isinstance(what, str) else (kind, *what))
                        if ts.got and n is not None:
                            ts.got[2] = n
                except Exception as e:
                    gap(f'{type_}: {e!r}')
        return call
    return make


def labelled(kind, type_, detail, before=None):
    """Wrap a coroutine function of a library: a span, and a label for the socket reads under it."""
    def make(fn):
        async def call(*a, **k):
            token = None
            try:
                if LABEL.get() == -1:
                    what = detail(a, k)
                    token = LABEL.set(io_id(kind, what))
                    ts = state()
                    n, root, t0 = ts.node, here(), now()
                    if before:
                        before(a, k)
            except Exception as e:
                gap(f'{type_}: {e!r}')
            try:
                return await fn(*a, **k)
            finally:
                if token is not None:
                    try:
                        LABEL.reset(token)
                        spans.append((type_, root, n, t0, now(), {'kind': kind, 'detail': what}))
                    except Exception as e:
                        gap(f'{type_}: {e!r}')
        return call
    return make


# ---------------------------------------------------------------- holds: locks, pools, limits

class Res:
    """A thing with a limited number of holders. Nothing is written until somebody waits for it."""
    __slots__ = ('id', 'owners', 'keep')

    def __init__(self, kind, fallback, capacity, name=None, f=None):
        while f is not None and f.f_back is not None and (f.f_code.co_filename.startswith((STD, '<')) or f.f_code.co_filename == HERE):
            f = f.f_back
        with lock:
            self.id = len(resources)
            resources.append([name, (f.f_code, f.f_lasti) if f else None, fallback, kind, capacity])
        self.owners = []

    @safe
    def grant(self, request, grant, waits, root=None, key=None, link=False):
        """An owner: [request, grant, root, hold id or -1, stack, key]. `link` says that the current node waited for it."""
        o = [request, grant, here() if root is None else root, -1, -1, key]
        if waits:
            self.show(o)
        self.owners.append(o)
        if link:
            n = state().node
            if n >= 0:
                fix(n, HOLD, o[3])
        return o

    def show(self, o):
        if o[3] < 0:
            o[3] = next(hold_ids)
            o[4] = stack(sys._getframe(1))
            open_holds[o[3]] = (self.id, o)

    @safe
    def contend(self):
        """Somebody waits: now it matters who holds."""
        for o in list(self.owners):
            self.show(o)

    @safe
    def release(self, t, root=None, key=None):
        owners = self.owners
        if not owners:
            return
        i = 0
        if len(owners) > 1:
            for j, o in enumerate(owners):
                if (o[5] == key) if key is not None else (o[2] == root):
                    i = j
                    break
        write_hold(self.id, owners.pop(i), t)


@safe
def write_hold(res, o, t):
    if o[3] >= 0:
        open_holds.pop(o[3], None)
        holds.extend((o[3], res, o[2], o[0], o[1], t, o[4]))


@safe
def never_granted(res, request, root):
    holds.extend((next(hold_ids), res, root, request, -1, -1, stack(sys._getframe(1))))


# ---------------------------------------------------------------- threading

RawLock = type(_thread.allocate_lock())
RawRLock = _thread.RLock


def internal(f):
    """The standard library's own locks protect a few instructions. Watching them costs more than they do."""
    name = f.f_code.co_filename
    return (name.startswith(STD) and 'site-packages' not in name and not name.startswith(STD + 'logging')) or name.startswith('<frozen')


class LockMeta(type):
    def __instancecheck__(cls, x):
        return type.__instancecheck__(cls, x) or type(x) is cls._raw


class Lock(metaclass=LockMeta):
    __slots__ = ('_l', '_res', '_own', '_waiters', '_rel', '_site', '_depth', '__weakref__')
    _raw = RawLock
    _new = staticmethod(_thread.allocate_lock)
    _label = 'threading.Lock'

    def __new__(cls):
        f = sys._getframe(1)
        if internal(f):
            return cls._new()
        self = object.__new__(cls)
        self._l = cls._new()
        self._own = self._res = None
        self._waiters = []
        self._rel = (0, -1, CMD)
        self._depth = 0
        code = f.f_code
        self._site = (code, f.f_lasti)
        if code.co_filename.startswith('<'):  # a dataclass field: the class that made it is one frame up
            self._site = (f.f_back.f_code, f.f_back.f_lasti) if f.f_back else self._site
        return self

    def acquire(self, blocking=True, timeout=-1):
        if self._l.acquire(False):
            self._depth += 1
            if self._depth == 1:
                try:
                    ts = tls.state
                    self._own = (clock(), ts.root, None)
                except AttributeError:
                    self._own = (clock(), CMD, None)
            return True
        if not blocking:
            if timeout != -1:
                return self._l.acquire(blocking, timeout)  # raises, as it should
            return False
        return self._wait(timeout)

    def _wait(self, timeout):
        ts = state()
        t0 = now()
        token = object()
        self._waiters.append(token)
        hidden, ts.hide = ts.hide, True
        ok = False
        try:
            ok = parked(self._l.acquire)(True, timeout)
        finally:
            ts.hide = hidden
            self._waiters.remove(token)
            if ok:
                self._depth = 1
                self._own = (clock(), ts.root, None)
            try:
                t1 = now()
                if t1 - t0 >= MIN_WAIT:
                    if self._res is None:
                        self._res = resource_at('lock', self._label, 1, self._site)
                    root = here()
                    h = next(hold_ids)
                    s = stack(sys._getframe(2))
                    if ok:
                        o = [t0, t1, root, h, s, None]
                        self._own = (clock(), root, o)
                        open_holds[h] = (self._res, o)
                    else:
                        holds.extend((h, self._res, root, t0, -1, -1, s))
                    if ts.running and not hidden:
                        t, n, r = self._rel
                        waited(ts, t0, REACTION, self._label, -1, t, n, CMD, hold=h, depth=3)
            except Exception as e:
                gap(f'{self._label}: {e!r}')
        return ok

    def release(self):
        if self._depth == 1:
            own = self._own
            if self._waiters or (own and own[2]):
                self._free(own)
            self._own = None
            self._depth = 0
            try:
                self._l.release()
            except RuntimeError:  # an RLock that another thread holds
                self._own, self._depth = own, 1
                raise
        elif self._depth:
            self._l.release()
            self._depth -= 1
        else:
            self._l.release()  # raises, as it should

    @safe
    def _free(self, own):
        ts = state()
        t = now()
        self._rel = (t, touch(ts, t), here())
        if not own:
            return
        if self._res is None:
            self._res = resource_at('lock', self._label, 1, self._site)
        if own[2]:
            write_hold(self._res, own[2], t)
        else:
            got = (own[0] + OFF) // 1000
            holds.extend((next(hold_ids), self._res, own[1], got, got, t, stack(sys._getframe(1))))

    __enter__ = acquire

    def __exit__(self, *_):
        self.release()

    def __getattr__(self, name):
        return getattr(object.__getattribute__(self, '_l'), name)

    def __repr__(self):
        return repr(self._l)

    def _at_fork_reinit(self):
        self._l._at_fork_reinit()
        self._own, self._depth, self._waiters = None, 0, []


class RLock(Lock):
    __slots__ = ()
    _raw = RawRLock
    _new = staticmethod(RawRLock)
    _label = 'threading.RLock'

    def _release_save(self):
        own, depth = self._own, self._depth
        if self._waiters or (own and own[2]):
            self._free(own)
        self._own, self._depth = None, 0
        return self._l._release_save(), depth

    def _acquire_restore(self, saved):
        self._l._acquire_restore(saved[0])
        self._own, self._depth = (clock(), state().root, None), saved[1]


def resource_at(kind, fallback, capacity, site, name=None):
    with lock:
        resources.append([name, site, fallback, kind, capacity])
        return len(resources) - 1


start_thread = _thread.start_new_thread


def unseen(orig):
    """A thread that `threading` does not know: from now on nobody can say who changed a variable."""
    def start_new_thread(*a):
        perfly_vars.strange[0] = True
        return orig(*a)
    return start_new_thread


def hook_threading():
    h = 'threading'
    T = threading
    patch(h, T, 'Lock', lambda o: Lock)
    patch(h, T, 'RLock', lambda o: RLock)
    patch(h, _thread, 'start_new_thread', unseen)
    names = {'Queue.get': 'queue.Queue.get', 'Queue.put': 'queue.Queue.put', 'Event.wait': 'threading.Event', 'Future.result': 'Future.result',
             'Future.exception': 'Future.result', 'Semaphore.acquire': 'threading.Semaphore', 'Barrier._wait': 'threading.Barrier'}

    def wait(orig):
        def wait(self, timeout=None):
            ts = state()
            if ts.hide or not ts.running:
                return orig(self, timeout)
            ts.hide = True
            t0 = now()
            try:
                return orig(self, timeout)
            finally:
                ts.hide = False
                try:
                    t, n, r = note_of(self) or (-1, -1, CMD)
                    f = sys._getframe(1)
                    waited(ts, t0, REACTION if t >= t0 else IO, names.get(f.f_code.co_qualname, 'threading.Condition'),
                           -1 if t >= t0 else ('other', 'a wait that ended with a timeout'), t, n, r)
                except Exception as e:
                    gap(f'threading.Condition: {e!r}')
        return wait

    @safe
    def woke(self):
        ts = state()
        t = now()
        self._perfly = (t, touch(ts, t), here())

    def notify(orig):
        def notify(self, n=1):
            if self._waiters:
                woke(self)
            return orig(self, n)
        return notify
    T.Condition()._waiters
    patch(h, T.Condition, 'wait', lambda orig: wait(parked(orig)))
    patch(h, T.Condition, 'notify', notify)

    @safe
    def sem_made(self, value, f):
        set_note(self, Res('pool', 'threading.Semaphore', value, f=f))

    def sem_init(orig):
        def __init__(self, value=1):
            orig(self, value)
            f = sys._getframe(1)
            if not internal(f):
                sem_made(self, value, f)
        return __init__

    def sem_acquire(orig):
        def acquire(self, blocking=True, timeout=None):
            res = note_of(self)
            if res is None:
                return orig(self, blocking, timeout)
            if orig(self, False):
                t = now()
                res.grant(t, t, False)
                return True
            if not blocking:
                return orig(self, blocking, timeout)
            t0 = now()
            res.contend()
            ts = state()
            before = ts.node
            if orig(self, blocking, timeout):
                res.grant(t0, now(), True, link=ts.node != before)
                return True
            never_granted(res.id, t0, here())
            return False
        return acquire

    def sem_release(orig):
        def release(self, n=1):
            res = note_of(self)
            if res is not None:
                for _ in range(n):
                    res.release(now(), here())
            return orig(self, n)
        return release
    S = T.Semaphore
    patch(h, S, '__init__', sem_init)
    patch(h, S, 'acquire', sem_acquire)
    patch(h, S, '__enter__', lambda o: S.acquire)
    patch(h, S, 'release', sem_release)
    patch(h, T.BoundedSemaphore, 'release', sem_release)

    @safe
    def started(self, ts, f):
        t = now()
        self._perfly = [t, touch(ts, t), here(), stack(f), -1, -1]

    @safe
    def first_node(self, ts, info):
        ts.name = self.name
        body = getattr(self, '_target', None) or type(self).run
        if info is None or (getattr(body, '__module__', '') or '').startswith(('concurrent.', 'multiprocessing.')):
            return False
        begin(ts, node(TICK, 'Thread', info[0], info[1], -1, info[2], info[3]), info[2], now())
        return True

    def start(orig):
        def start(self):
            ts = state()
            started(self, ts, sys._getframe(1))
            hidden, ts.hide = ts.hide, True  # it waits until the thread has started; that is not a wait of the app
            try:
                return orig(self)
            finally:
                ts.hide = hidden
        return start

    def bootstrap(orig):
        def _bootstrap_inner(self):
            info = note_of(self)
            ts = state()
            # A worker of a pool runs code of the program only in its jobs and in `named_pool`.
            if getattr(getattr(self, '_target', None), '__module__', '') != 'concurrent.futures.thread':
                awake(ts)
            try:
                if not first_node(self, ts, info):
                    return orig(self)
                try:
                    return orig(self)
                finally:
                    t = now()
                    info[4], info[5] = t, ts.node
                    stop(ts, t)
                    ts.node = -1
            finally:
                asleep(ts)
        return _bootstrap_inner

    def join(orig):
        def join(self, timeout=None):
            ts = state()
            if ts.hide or not ts.running:
                return orig(self, timeout)
            ts.hide = True
            t0 = now()
            try:
                return orig(self, timeout)
            finally:
                ts.hide = False
                info = note_of(self) or (0, -1, CMD, -1, -1, -1)
                if info[4] >= t0:
                    waited(ts, t0, REACTION, 'Thread.join', -1, info[4], info[5], info[2])
                else:
                    waited(ts, t0, IO, 'Thread.join', ('other', f'thread {self.name}'))
        return join
    patch(h, T.Thread, 'start', start)
    patch(h, T.Thread, '_bootstrap_inner', bootstrap)
    patch(h, T.Thread, 'join', lambda orig: join(parked(orig)))
    patch(h, T, '_shutdown', blocking('other', 'threading._shutdown', lambda a, k: 'threads that are still alive at exit', True))


# ---------------------------------------------------------------- asyncio

class Reader:
    """A watched socket or pipe. asyncio runs the same handle again each time it is ready."""
    __slots__ = ('node', 'used', 'io', 'type', 'end', 'last')


def address(a):
    if isinstance(a, tuple) and len(a) >= 2:
        return f'{hosts.get(a[0], a[0])}:{a[1]}'
    return str(a) if a else 'unix socket'


def describe(cb, args, what):
    """What a reader or writer callback is for: (type, io kind, detail)."""
    name = getattr(cb, '__name__', '')
    owner = getattr(cb, '__self__', None)
    if name == '_accept_connection':
        sock = args[1] if len(args) > 1 else None
        return 'accept', 'net', 'a new connection on ' + address(sock.getsockname() if sock else None)
    if name == '_sock_connect_cb':
        return 'connect', 'net', 'connect to ' + address(args[2])
    if name == '_do_wait':
        return 'subprocess', 'child', children.get(args[0], ('a child process',))[0]
    extra = getattr(owner, '_extra', None)
    if isinstance(extra, dict):
        if 'pipe' in extra:
            return f'pipe {what}', 'child', 'pipe to a child process'
        if getattr(owner, '_server', None) is not None:
            return f'socket {what}', 'net', 'the client of this server'
        return f'socket {what}', 'net', address(extra.get('peername'))
    for a in args:
        if hasattr(a, 'getpeername'):
            try:
                return f'socket {what}', 'net', address(a.getpeername())
            except OSError:
                break
    return f'socket {what}', 'net', name or 'a socket'


def hook_asyncio(asyncio):
    h = 'asyncio'
    from asyncio import base_events, events, locks, queues, streams, tasks
    Loop, Handle = base_events.BaseEventLoop, events.Handle
    TASK = tuple({tasks.Task, tasks._PyTask})
    BUSY = 1000
    monotonic = time.monotonic
    probe = Handle.__init__, Handle._run, events.TimerHandle.__init__, Loop.run_forever, Loop._add_callback
    del probe

    def handle_init(orig):
        def __init__(self, callback, args, loop, context=None):
            orig(self, callback, args, loop, context)
            try:
                new_handle(self, callback, args)
            except Exception as e:
                fail(h, e)
        return __init__

    def new_handle(self, callback, args):
        t = (clock() + OFF) // 1000
        ts = state()
        cur = ts.node
        if ts.linger is not None:
            ts.linger[2] = t
        ctx = self._context
        root = ctx.get(ROOT, CMD)
        if root == CMD and cur >= 0:
            root = ts.root
        i = id(self)
        readers.pop(i, None)
        s = getattr(callback, '__self__', None)
        if s is not None and isinstance(s, TASK):
            info = infos.get(id(s))
            if info is not None and info[0] and args and not isinstance(args[0], BaseException):
                f = args[0]
                p = ts.settles.get(id(f))
                if p is None:
                    owner = infos.get(id(f))
                    name = type(f).__name__
                    if owner is not None:
                        p = node(REACTION, 'asyncio.Task', owner[2], owner[3], -1, owner[4], -1, t, cur)
                    else:
                        p = node(REACTION, 'asyncio.gather' if name == '_GatheringFuture' else 'asyncio.Future', info[0], info[1], -1, root, -1, t, cur)
                    ts.settles[id(f)] = p
                n = node(REACTION, 'asyncio.Task', info[0], info[1], p, root, task_stack(s))
                if ts.io:  # the bytes that this task waited for: now it is known whose they are
                    fix(cur, ROOTCOL, root)
                    label = ctx.get(LABEL, -1)
                    if label >= 0:
                        fix(cur, IOCOL, label)
            else:
                # The first step, `sleep(0)`, or a task whose wait began inside an eager start.
                n = node(TICK, 'asyncio.Task', t, cur, -1, root, stack(sys._getframe(2)) if info is None else task_stack(s))
                if info is None:
                    infos[id(s)] = info = [0, -1, t, cur, root]
            pend[i] = (n, root, t, info, None)
            return
        pend[i] = (node(TICK, 'asyncio.Handle', t, cur, -1, root, stack(sys._getframe(2))), root, t, None, None)

    def timer_init(orig):
        def __init__(self, when, callback, args, loop, context=None):
            orig(self, when, callback, args, loop, context)
            try:
                n = pend[id(self)][0]
                fix(n, KIND, TIMER)
                fix(n, TYPE, timer_name)
                fix(n, DELAY, max(0, round((when - monotonic()) * 1e6)))
            except Exception as e:
                fail(h, e)
        return __init__
    with lock:
        timer_name = text('asyncio.TimerHandle')

    def handle_run(orig):
        def _run(self):
            e = pend.get(id(self))
            if e is None:
                return orig(self)
            n, root, settled, info, reader = e
            ts = state()
            if ts.linger is not None:
                flush(ts)
            if ts.settles:
                ts.settles = {}
            ts.node, ts.root, ts.settled, ts.io, ts.task = n, root, settled, reader is not None, info or n
            if counting[0] and (len(running) > 1 or late[0] and mine(ts)):
                edge()
                late[0] = False
            ts.running = True
            ts.t0 = (clock() + OFF) // 1000
            try:
                return orig(self)
            finally:
                t1 = (clock() + OFF) // 1000
                if counting[0]:
                    if len(running) > 1 or mine(ts):
                        edge()
                    else:
                        late[0] = True
                runs.extend((ts.node, ts.tid, ts.t0, t1, ts.turn))
                ts.last, ts.end = ts.node, t1
                ts.running = ts.io = False
                ts.node = -1
                if info is not None:
                    info[0], info[1] = t1, n
                    s = getattr(self._callback, '__self__', None)
                    if s is not None and s.done():
                        infos.pop(id(s), None)
                elif reader is not None:
                    reader.end, reader.last = t1, n
        return _run

    def add_callback(orig):
        def _add_callback(self, handle):
            r = readers.get(id(handle))
            if r is not None:
                readable(handle, r)
            return orig(self, handle)
        return _add_callback

    @safe
    def readable(handle, r):
        t = now()
        ts = state()
        if r.used:
            n = node(IO, r.type, r.end or t, r.last, -1, CMD, -1, io=r.io)
        else:
            n, r.used = r.node, True
        fix(n, DONE, ts.poll or t)
        pend[id(handle)] = (n, CMD, t, None, r)

    def watch(what):
        def make(orig):
            def add(self, fd, callback, *args, **k):
                handle = orig(self, fd, callback, *args, **k)
                try:
                    i = id(handle)
                    if getattr(callback, '__name__', '') == '_read_from_self':
                        pend.pop(i, None)
                        return handle
                    e = pend.get(i)
                    if handle is not None and e is not None:
                        r = Reader()
                        type_, kind, detail = describe(callback, args, what)
                        r.node, r.used, r.io, r.type, r.end, r.last = e[0], False, io_id(kind, detail), type_, 0, e[0]
                        with lock:
                            fix(r.node, TYPE, text(type_))
                        fix(r.node, KIND, IO)
                        fix(r.node, IOCOL, r.io)
                        readers[i] = r
                except Exception as e:
                    gap(f'asyncio sockets: {e!r}')
                return handle
            return add
        return make

    def process_events(orig):
        def _process_events(self, event_list):
            ts = state()
            t = (clock() + OFF) // 1000
            ts.turn += 1
            ts.busy = (ts.busy[1], ts.busy[2], max(0, ts.end - ts.poll) if ts.poll else 0)
            ts.poll = t
            return orig(self, event_list)
        return _process_events

    def run_forever(orig):
        def run_forever(self):
            return in_loop(ts := state(), orig, (self,), 'asyncio event loop')
        return run_forever

    def set_task_factory(orig):
        def set_task_factory(self, factory):
            if 'eager' in getattr(factory, '__qualname__', ''):
                gap('An eager task factory is in use: the first wait of a task that started eagerly has no start time.')
            return orig(self, factory)
        return set_task_factory

    patch(h, Handle, '__init__', handle_init)
    patch(h, events.TimerHandle, '__init__', timer_init)
    patch(h, Handle, '_run', handle_run)
    codes[id(Handle._run.__code__)] = STOP
    patch(h, Loop, '_add_callback', add_callback)
    patch(h, Loop, 'run_forever', run_forever)
    patch(h, Loop, 'set_task_factory', set_task_factory)
    attempt('asyncio locks', hook_locks, locks, queues)
    attempt('asyncio.start_server', hook_streams, streams)
    try:
        from asyncio.selector_events import BaseSelectorEventLoop as S
    except ImportError as e:
        return gap(f'asyncio sockets are not seen: {e}')

    def sockets():
        patch('asyncio sockets', S, '_process_events', process_events)
        patch('asyncio sockets', S, '_add_reader', watch('read'))
        patch('asyncio sockets', S, '_add_writer', watch('write'))
    attempt('asyncio sockets', sockets)

    def foreign():
        def run(orig):
            def run(self, coro, **k):
                loop = self.get_loop()
                if isinstance(loop, Loop):
                    return orig(self, coro, **k)
                gap(f'{type(loop).__module__} runs the event loop: its callbacks, timers, sockets and waits are not seen. '
                    'Only requests, library calls, executors, threads and samples are. Record with the asyncio loop to see the rest (uvicorn: --loop asyncio).')
                return in_loop(state(), lambda: orig(self, coro, **k), (), f'{type(loop).__module__} event loop')
            return run
        patch('asyncio.Runner', asyncio.Runner, 'run', run)
    attempt('asyncio.Runner', foreign)


def in_loop(ts, fn, args, type_):
    """The code that starts a loop waits until the loop stops."""
    if counting[0]:
        edge()
    outer, task = (ts.node, ts.root) if ts.running else None, ts.task
    t0 = now()
    stop(ts, t0)
    ts.node = ts.last = -1
    ts.loop += 1
    ts.isloop = True
    ts.end = ts.poll = 0
    if type_ != 'asyncio event loop':
        ts.task = None
    try:
        return fn(*args)
    finally:
        if counting[0]:
            edge()
        ts.loop -= 1
        ts.node = -1
        ts.task = task
        if outer:
            after_loop(ts, t0, type_, outer, sys._getframe(2))


@safe
def after_loop(ts, t0, type_, outer, f):
    t = now()
    p = node(REACTION, type_, t0, outer[0], -1, outer[1], -1, ts.end or t, ts.last)
    begin(ts, node(REACTION, type_, t0, outer[0], p, outer[1], stack(f)), outer[1], t)


def hook_locks(locks, queues):
    h = 'asyncio locks'

    @safe
    def made(self, kind, label, f):
        set_note(self, Res(kind, label, 1 if kind == 'lock' else self._value, f=f))

    def init(kind, label):
        def make(orig):
            def __init__(self, *a, **k):
                orig(self, *a, **k)
                made(self, kind, label, sys._getframe(1))
            return __init__
        return make

    def acquire(orig):
        async def acquire(self):
            res = note_of(self)
            if res is None:
                return await orig(self)
            t0 = now()
            if not self.locked():
                ok = await orig(self)
                res.grant(t0, t0, False)
                return ok
            res.contend()
            ok = False
            try:
                ok = await orig(self)
            finally:
                if ok:
                    ts = state()
                    # The one who let go gave it to this task then, not when this task could run.
                    res.grant(t0, ts.settled if ts.settled >= t0 else now(), True, link=True)
                else:
                    never_granted(res.id, t0, here())
            return ok
        return acquire

    def release(orig):
        def release(self):
            res = note_of(self)
            if res is not None:
                res.release(now(), here())
            return orig(self)
        return release
    for cls, kind, label in ((locks.Lock, 'lock', 'asyncio.Lock'), (locks.Semaphore, 'pool', 'asyncio.Semaphore')):
        patch(h, cls, '__init__', init(kind, label))
        patch(h, cls, 'acquire', acquire)
        patch(h, cls, 'release', release)

    # A queue is a pool when the thing that somebody took comes back to it.
    def q_init(orig):
        def __init__(self, *a, **k):
            orig(self, *a, **k)
            f = sys._getframe(1)
            self._perfly = [None, {}, (f.f_code, f.f_lasti)]
        return __init__

    @safe
    def took(self, p, item):
        try:
            r = weakref(item)
        except TypeError:
            return
        t = now()
        o = [t, t, here(), -1, -1, None]
        p[1][id(item)] = (r, o)
        if p[0]:
            p[0].owners.append(o)
        elif len(p[1]) > 1000:  # things go out and none comes back: not a pool
            p[1] = None

    @safe
    def got(p, item, t0):
        o = p[1].get(id(item))
        if o is not None:
            ts = state()
            o[1][0], o[1][1] = t0, ts.settled if ts.settled >= t0 else now()
            if p[0]:
                p[0].show(o[1])
                if ts.node >= 0:
                    fix(ts.node, HOLD, o[1][3])

    @safe
    def gave(self, p, item):
        e = p[1].pop(id(item), None)
        if e is None or e[0]() is not item:
            return
        o = e[1]
        if p[0] is None:
            p[0] = Res('pool', f'asyncio.{type(self).__name__}', 0)
            resources[p[0].id][1] = p[2]
            p[0].owners = [x[1] for x in p[1].values()] + [o]
            if self._getters:  # they wait already
                p[0].contend()
        r = resources[p[0].id]
        r[4] = max(r[4], self.qsize() + len(p[1]) + 1)
        if o in p[0].owners:
            p[0].owners.remove(o)
        write_hold(p[0].id, o, now())

    def get(orig):
        async def get(self):
            t0 = now()
            p = note_of(self)
            waits = p and p[1] is not None and self.empty()
            if waits and p[0]:
                p[0].contend()
            item = await orig(self)
            if waits and p[1] is not None:
                got(p, item, t0)
            return item
        return get

    def get_nowait(orig):
        def get_nowait(self):
            item = orig(self)
            p = note_of(self)
            if p and p[1] is not None:
                took(self, p, item)
            return item
        return get_nowait

    def put_nowait(orig):
        def put_nowait(self, item):
            p = note_of(self)
            if p and p[1]:
                gave(self, p, item)
            return orig(self, item)
        return put_nowait
    Q = queues.Queue
    patch(h, Q, '__init__', q_init)
    patch(h, Q, 'get', get)
    patch(h, Q, 'get_nowait', get_nowait)
    patch(h, Q, 'put_nowait', put_nowait)


# ---------------------------------------------------------------- requests

@safe
def kernel_wait(root, ts):
    """The loop could not read a socket while it was busy. Nobody saw how much of that this request waited."""
    if max(ts.busy) >= 1000:
        roots[root].attrs['kernel_wait_max_us'] = max(ts.busy)


def hook_streams(streams):
    """`asyncio.start_server`: one root for each connection, named by its first line when that is HTTP."""
    h = 'asyncio.start_server'

    @safe
    def connected(reader):
        ts = state()
        i = open_root('job', 'connection', now(), ts.node)
        reader._perfly = i
        kernel_wait(i, ts)
        fix(ts.node, ROOTCOL, i)
        ts.root = i
        return i

    def made(orig):
        def connection_made(self, transport):
            reader = self._stream_reader
            if self._client_connected_cb is None or reader is None:
                return orig(self, transport)
            i = connected(reader)
            if i is None:
                return orig(self, transport)
            token = ROOT.set(i)
            try:
                return orig(self, transport)
            finally:
                ROOT.reset(token)
                roots[i].task = infos.get(id(getattr(self, '_task', None)))  # the task of the program for this connection
        return connection_made

    def feed(orig):
        def feed_data(self, data):
            i = note_of(self)
            if i is not None:
                try:
                    r = roots[i]
                    ts = state()
                    if ts.io and ts.root == CMD:
                        ts.root = i
                        fix(ts.node, ROOTCOL, i)
                    if r.path is None:
                        r.path = ''
                        first = bytes(data[:4096]).split(b'\r\n\r\n', 1)[0].decode('latin-1').split('\r\n')
                        words = first[0].split(' ')
                        if len(words) == 3 and words[2].startswith('HTTP/'):
                            r.kind, r.name = 'http', f'{words[0]} {route(words[1])}'
                            r.attrs['path'] = words[1].split('?', 1)[0][:200]
                            for line in first[1:]:
                                if line.lower().startswith(HEADER + ':'):
                                    parents[i] = line.split(':', 1)[1].strip()
                    elif r.t1 >= 0:
                        gap('A connection of asyncio.start_server sent more after its request ended. Only the first request is a root.')
                except Exception as e:
                    gap(f'{h}: {e!r}')
            return orig(self, data)
        return feed_data

    def close(orig):
        def close(self):
            i = note_of(self._reader)
            if i is not None:
                close_root(i)
            return orig(self)
        return close

    def lost(orig):
        def connection_lost(self, exc):
            i = note_of(self._stream_reader)
            if i is not None:
                close_root(i, exc is not None)
            return orig(self, exc)
        return connection_lost
    P = streams.StreamReaderProtocol
    patch(h, P, 'connection_made', made)
    patch(h, P, 'connection_lost', lost)
    patch(h, streams.StreamReader, 'feed_data', feed)
    patch(h, streams.StreamWriter, 'close', close)


def asgi(app):
    async def perfly_asgi(scope, receive, send):
        if scope.get('type') != 'http':
            return await app(scope, receive, send)
        ready = False
        outer = ROOT.get()
        if outer != CMD and roots[outer] and roots[outer].scope is not None:
            return await app(scope, receive, send)  # a mounted app: the request is a root already
        try:
            ts = state()
            info = task_info()
            t0, first = (info[2], info[3]) if info else (now(), ts.node)
            header = next((v.decode('latin-1') for k, v in scope.get('headers', ()) if k.lower() == HEADER.encode()), None)
            i = open_root('http', '', t0, first if first >= 0 else ts.node, header)
            r = roots[i]
            r.scope, r.path = scope, scope['path']
            r.attrs['path'] = scope['path'][:200]
            kernel_wait(i, ts)
            if ts.node >= 0:
                fix(ts.node, ROOTCOL, i)
                ts.root = i
            ROOT.set(i)
            ready = True
        except Exception as e:
            gap(f'ASGI: {e!r}')

        async def perfly_send(message):
            await send(message)
            try:
                if message['type'] == 'http.response.start':
                    r.attrs['status'] = message['status']
                    r.failed = message['status'] >= 500
                elif message['type'] == 'http.response.body' and not message.get('more_body'):
                    name_asgi(r)
                    close_root(i)
            except Exception as e:
                gap(f'ASGI: {e!r}')
        if not ready:
            return await app(scope, receive, send)
        try:
            return await app(scope, receive, perfly_send)
        except BaseException:
            r.failed = True
            raise
        finally:
            name_asgi(r)
            close_root(i)
            ROOT.set(outer)
    return perfly_asgi


def in_task():
    aio = sys.modules.get('asyncio')
    try:
        return aio.current_task() is not None
    except Exception:
        return False


def task_info():
    aio = sys.modules.get('asyncio')
    try:
        return infos.get(id(aio.current_task()))
    except Exception:
        return None


@safe
def name_asgi(r):
    scope = r.scope
    if not isinstance(scope, dict) or r.name and r.t1 >= 0:
        return
    path = getattr(scope.get('route'), 'path', None)
    if not isinstance(path, str):
        parts = r.path.split('/')
        for k, v in (scope.get('path_params') or {}).items():
            parts = ['{%s}' % k if p == str(v) else p for p in parts]
        path = route('/'.join(parts))
    r.name = f"{scope['method']} {path}"
    r.scope = ()


def wsgi(app):
    def perfly_wsgi(environ, start_response):
        ts = state()
        outer = ts.root
        if outer != CMD and roots[outer] and roots[outer].t1 < 0:
            return note(app, roots[outer], environ, start_response)
        i = split_root(ts, 'http', f"{environ.get('REQUEST_METHOD', 'GET')} {route(environ.get('PATH_INFO') or '/')}", 'WSGI request',
                       environ.get('HTTP_X_PERFLY_ROOT'))
        if i is None:
            return app(environ, start_response)
        token = ROOT.set(i)
        done = False
        try:
            body = note(app, roots[i], environ, start_response)
            if isinstance(body, (list, tuple)) or type(body).__name__ == 'FileWrapper':
                done = True
                return body
            return Body(body, i, outer)
        except BaseException:
            roots[i].failed = done = True
            raise
        finally:
            ROOT.reset(token)
            if done:
                end_root(ts, i, outer)

    def note(app, r, environ, start_response):
        def start(status, *a, **k):
            try:
                r.attrs['status'] = int(status[:3])
                r.failed = r.attrs['status'] >= 500
            except ValueError:
                pass
            return start_response(status, *a, **k)
        r.attrs.setdefault('path', (environ.get('PATH_INFO') or '/')[:200])
        return app(environ, start)
    return perfly_wsgi


class Body:
    """A WSGI response that the server reads piece by piece. The request ends with the last piece."""

    def __init__(self, body, root, outer):
        self.body, self.root, self.outer = body, root, outer
        self.it = iter(body)

    def __iter__(self):
        return self

    def __next__(self):
        return next(self.it)

    def close(self):
        try:
            if hasattr(self.body, 'close'):
                self.body.close()
        finally:
            end_root(state(), self.root, self.outer)


def hook_uvicorn(m):
    def load(orig):
        def load(self):
            r = orig(self)
            self.loaded_app = asgi(self.loaded_app)
            return r
        return load
    patch('uvicorn.config', m.Config, 'load', load)


def hook_starlette(m):
    def call(orig):
        async def __call__(self, scope, receive, send):
            await asgi(functools.partial(orig, self))(scope, receive, send)
        return __call__
    patch('starlette.applications', m.Starlette, '__call__', call)


def hook_wsgi_class(attr):
    def hook(m):
        def call(orig):
            def __call__(self, environ, start_response):
                return wsgi(functools.partial(orig, self))(environ, start_response)
            return __call__
        patch(m.__name__, getattr(m, attr), '__call__', call)
    return hook


def hook_gunicorn(m):
    patch(m.__name__, m.BaseApplication, 'wsgi', lambda orig: lambda self: note_of(self) or self.__dict__.setdefault('_perfly', wsgi(orig(self))))


def hook_http_server(m):
    """The standard library's HTTP server, and what is built on it: wsgiref and werkzeug."""
    h, H = m.__name__, m.BaseHTTPRequestHandler

    @safe
    def opened(self, t):
        end(self)
        ts = state()
        i = split_root(ts, 'http', f'{self.command} {route(self.path)}', 'HTTP request', self.headers.get(HEADER), t)
        self._perfly = i
        roots[i].attrs['path'] = self.path.split('?', 1)[0][:200]
        ROOT.set(i)

    @safe
    def end(self):
        i = self.__dict__.pop('_perfly', None)
        if i is not None:
            ROOT.set(CMD)
            end_root(state(), i)

    @safe
    def answered(self, code):
        i = note_of(self)
        if i is not None:
            roots[i].attrs['status'] = int(code)
            roots[i].failed = int(code) >= 500

    def parse(orig):
        def parse_request(self):
            t = now()
            ok = orig(self)
            if ok:
                opened(self, t)
            return ok
        return parse_request

    def sent(orig):
        def send_response(self, code, *a, **k):
            answered(self, code)
            return orig(self, code, *a, **k)
        return send_response

    def after(orig):
        def done(self):
            try:
                return orig(self)
            finally:
                end(self)
        return done
    patch(h, H, 'parse_request', parse)
    patch(h, H, 'send_response', sent)
    patch(h, H, 'handle_one_request', after)
    patch(h, H, 'finish', after)


# ---------------------------------------------------------------- executors and processes

def label_of(fn):
    """The name of the job. `asyncio.to_thread` and `Executor.map` hide it in a partial."""
    for _ in range(5):
        if isinstance(fn, functools.partial):
            inner = getattr(fn.func, '__name__', '') in ('run', '_process_chunk') and fn.args
            fn = fn.args[0] if inner else fn.func
        else:
            break
    name = getattr(fn, '__qualname__', None) or type(fn).__qualname__
    module = getattr(fn, '__module__', None)
    return f'{module}.{name}' if module and module != '__main__' else name


def executor(self, f, kind):
    res = note_of(self)
    if res is None:
        prefix = getattr(self, '_thread_name_prefix', '')
        name = 'asyncio default executor' if prefix == 'asyncio' else prefix if prefix and not prefix.startswith('ThreadPoolExecutor-') else None
        self._perfly = res = Res(kind, type(self).__name__, self._max_workers, name, f)
    return res


def named_pool(kind):
    def make(orig):
        def __init__(self, *a, **k):
            if VARS and kind == 'threads' and k.get('initializer'):
                k['initializer'] = initializer(k['initializer'])
            elif VARS and kind == 'threads' and len(a) > 2 and a[2]:
                a = (*a[:2], initializer(a[2]), *a[3:])
            orig(self, *a, **k)
            try:
                executor(self, sys._getframe(1), kind)
            except Exception as e:
                gap(f'{type(self).__name__}: {e!r}')
        return __init__
    return make


class Work:
    """One job of a thread pool. It runs as its own node on the worker's thread."""
    __slots__ = ('fn', 'node', 'root', 'res', 't', 'stack')

    def __init__(self, fn, res, f):
        self.fn, self.res, self.t, self.root = fn, res, now(), here()
        self.stack = stack(f)
        self.node = node(IO, 'ThreadPoolExecutor', self.t, touch(state(), self.t), -1, self.root, self.stack, io=io_id('threadpool', label_of(fn)))

    def __call__(self, *a, **k):
        ts = state()
        o = None if ts.running else self.start(ts)
        if o is None:
            return self.fn(*a, **k)
        token = ROOT.set(self.root)
        try:
            return self.fn(*a, **k)
        finally:
            ROOT.reset(token)
            self.end(ts, o)

    @safe
    def start(self, ts):
        if not ts.name:
            ts.name = threading.current_thread().name
        t0 = now()
        h = next(hold_ids)
        fix(self.node, HOLD, h)
        o = [self.t, t0, self.root, h, self.stack, None]
        open_holds[h] = (self.res.id, o)
        awake(ts)
        begin(ts, self.node, self.root, t0)
        return o

    @safe
    def end(self, ts, o):
        t1 = now()
        write_hold(self.res.id, o, t1)
        ts.running = False
        ts.last, ts.end = ts.node, t1
        ts.linger = [ts.node, ts.t0, t1]  # the pool settles the future right after this
        ts.ending = True


def hook_thread_pool(m):
    def submit(orig):
        def submit(self, fn, /, *a, **k):
            try:
                if type(self).__name__ == 'InterpreterPoolExecutor':
                    gap('Jobs of an InterpreterPoolExecutor are not seen.')
                else:
                    fn = Work(fn, executor(self, sys._getframe(1), 'threads'), sys._getframe(1))
            except Exception as e:
                gap(f'ThreadPoolExecutor: {e!r}')
            return orig(self, fn, *a, **k)
        return submit

    def settled(orig):
        def _invoke_callbacks(self):
            ts = state()
            if not ts.ending:
                return orig(self)
            ts.ending = False
            try:
                return orig(self)
            finally:
                asleep(ts)  # the job on this thread is over, and what waited for it was told
        return _invoke_callbacks
    from concurrent.futures import Future
    patch(m.__name__, Future, '_invoke_callbacks', settled)
    patch(m.__name__, m.ThreadPoolExecutor, '__init__', named_pool('threads'))
    patch(m.__name__, m.ThreadPoolExecutor, 'submit', submit)


class Timed:
    """What a job in another process returns, with the time it ran."""

    def __init__(self, value, t0, t1):
        self.value, self.t0, self.t1 = value, t0, t1


class ProcessWork:
    """One job of a process pool. The other process unpickles it, so that process must be able to import this module."""

    def __init__(self, fn, parent):
        self.fn, self.parent, self.name = fn, parent, label_of(fn)

    def __call__(self, *a, **k):
        if not installed[0]:
            return self.fn(*a, **k)
        ts = state()
        outer = ts.root
        if not ts.running:
            begin(ts, node(ENTRY, 'process pool worker', now(), -1, -1, CMD, -1), CMD, now())
        i = split_root(ts, 'job', self.name, 'ProcessPoolExecutor', self.parent)
        if i is None:
            return self.fn(*a, **k)
        token = ROOT.set(i)
        failed = True
        try:
            value = self.fn(*a, **k)
            failed = False
        finally:
            ROOT.reset(token)
            end_root(ts, i, outer, failed)
        return Timed(value, roots[i].t0, roots[i].t1)


def hook_process_pool(m):
    h = m.__name__

    @safe
    def asked(self, fn, f):
        res, t, root, s = executor(self, f, 'pool'), now(), here(), stack(f)
        n = node(IO, 'ProcessPoolExecutor', t, touch(state(), t), -1, root, s, io=io_id('child', label_of(fn)))
        return ProcessWork(fn, ref(root)), (n, res.id, t, root, s)

    @safe
    def ran(job, t0, t1):
        n, res, t, root, s = job
        done = min(max(t1, t), now())
        hold = next(hold_ids)
        holds.extend((hold, res, root, t, min(max(t0, t), done), done, s))
        fix(n, HOLD, hold)
        fix(n, DONE, done)

    def settle(future, name, job):
        """The pool's own thread settles the future. That is the run of this job in this process."""
        real = getattr(future, name)

        def set_it(value):
            future.__dict__.pop(name, None)
            if type(value) is Timed:
                ran(job, value.t0, value.t1)
                value = value.value
            ts = state()
            if ts.running:
                return real(value)
            begin(ts, job[0], job[3], now())
            try:
                return real(value)
            finally:
                stop(ts, now())
                ts.node = -1
        setattr(future, name, set_it)

    def submit(orig):
        def submit(self, fn, /, *a, **k):
            work, job = asked(self, fn, sys._getframe(1)) or (fn, None)
            future = orig(self, work, *a, **k)
            if job:
                settle(future, 'set_result', job)
                settle(future, 'set_exception', job)
            return future
        return submit
    patch(h, m.ProcessPoolExecutor, '__init__', named_pool('pool'))
    patch(h, m.ProcessPoolExecutor, 'submit', submit)


def hook_mp_process(m):
    h, P = m.__name__, m.BaseProcess

    @safe
    def tell(self):
        self._perfly_parent = ref(here())

    @safe
    def listen(self):
        cmd['parent'] = self.__dict__.get('_perfly_parent') or cmd['parent']
        target = self.__dict__.get('_target')
        cmd['name'] = 'process ' + label_of(target).removeprefix('__mp_main__.') if target else 'process ' + self.name.rstrip('0123456789').rstrip('-')

    def start(orig):
        def start(self):
            tell(self)
            return orig(self)
        return start

    def bootstrap(orig):
        def _bootstrap(self, *a, **k):
            listen(self)
            return orig(self, *a, **k)
        return _bootstrap
    patch(h, P, 'start', start)
    patch(h, P, '_bootstrap', bootstrap)
    patch(h, P, 'join', blocking('child', 'Process.join', lambda a, k: f'process {a[0].name}'))


# Linux, from Python 3.14 on: a process that imports the program once, and then forks itself for each new process.
SERVER = any('multiprocessing.forkserver' in a for a in sys.orig_argv)


def hook_mp_server(m):
    """Writes the recording of that server when its imports are done. After that it only forks and waits, and it ends after the program, when perfly may have read all files."""
    def close(orig):
        def _close_stdin():
            if SERVER and os.getpid() == PID and not dumped:  # each child of it calls this too
                cmd['parent'] = cmd['parent'] or f'{PARENT}:command'
                save(False)
            return orig()
        return _close_stdin
    patch(m.__name__, m.util, '_close_stdin', close)
    # In the program: it waits here until the server has done its imports and takes the next request.
    what = lambda a, k: ('the server of multiprocessing', getattr(m._forkserver, '_forkserver_pid', None) or -1)
    patch(m.__name__, m, 'connect_to_new_process', blocking('child', 'multiprocessing', what))
    patch(m.__name__, m, 'read_signed', blocking('child', 'multiprocessing', what))  # the answer, with the pid of the new process


def hook_mp_queues(m):
    for cls in (m.Queue, m.SimpleQueue):
        patch(m.__name__, cls, 'get', blocking('other', 'multiprocessing.Queue.get', lambda a, k: 'a message from another process'))


def hook_mp_connection(m):
    from itertools import count
    from zlib import crc32
    pipes = count()

    def send(orig):
        def _send_bytes(self, buf):
            out = orig(self, buf)
            try:
                ts, t = state(), now()
                if not hasattr(self, '_perfly_pipe'):
                    self._perfly_pipe = next(pipes)
                messages['sent'].append((f'{len(buf)}:{crc32(buf)}', t, touch(ts, t), self._perfly_pipe))
            except Exception as e:
                gap(f'Connection.send: {e!r}')
            return out
        return _send_bytes

    def recv(orig):
        def _recv_bytes(self, *a, **k):
            out = orig(self, *a, **k)
            try:
                with out.getbuffer() as buf:
                    state().got = got = [f'{len(buf)}:{crc32(buf)}', now(), -1]
                messages['got'].append(got)
            except Exception as e:
                gap(f'Connection.recv: {e!r}')
            return out
        return _recv_bytes
    patch(m.__name__, m.Connection, '_send_bytes', send)
    patch(m.__name__, m.Connection, '_recv_bytes', recv)
    patch(m.__name__, m.Connection, '_recv_bytes', blocking('other', 'multiprocessing.Connection.recv', lambda a, k: 'a message from another process'))


def command(args):
    if isinstance(args, (str, bytes, os.PathLike)):
        args = [args]
    parts = [os.fsdecode(a) for a in args]
    return ' '.join(parts)[:300], parts


def hook_subprocess(m):
    h, P, left = m.__name__, m.Popen, {}  # left: what the command line of a child names, until it ends

    @safe
    def begins(a, k):
        given = dict(zip(('args', 'bufsize', 'executable', 'stdin', 'stdout', 'stderr', 'preexec_fn', 'close_fds', 'shell', 'cwd'), a), **k)
        return perfly_disk.started(command(given['args'])[1], given.get('shell'), given.get('cwd'))

    @safe
    def ends(pid):
        perfly_disk.ended(pid, left.pop(pid, None))

    def status(orig):
        def _handle_exitstatus(self, *a, **k):
            try:
                return orig(self, *a, **k)
            finally:
                ends(self.pid)
        return _handle_exitstatus

    def init(orig):
        def __init__(self, *a, **k):
            a = list(a)
            try:
                env = a[10] if len(a) > 10 else k.get('env')
                env = dict(os.environ if env is None else env)
                env['PERFLY_ROOT'] = ref(here())
                if len(a) > 10:
                    a[10] = env
                else:
                    k['env'] = env
            except Exception as e:
                gap(f'{h}: {e!r}')
            seen = begins(a, k)
            orig(self, *a, **k)
            try:
                if not sampling[0]:
                    start_sampler()
                line, parts = command(a[0] if a else k['args'])
                for f in (self.stdout, self.stderr):
                    f = getattr(getattr(f, 'buffer', f), 'raw', f)
                    if type(f).__name__ == 'Pipe':
                        f.pid = self.pid
                if seen:
                    left[self.pid] = seen
                children[self.pid] = (line, os.path.basename(parts[0]).startswith('python') and bool(env.get('PERFLY_OUT')))
            except Exception as e:
                gap(f'{h}: {e!r}')
        return __init__

    def what(a, k):
        return children.get(a[0].pid, ('a child process',))[0], a[0].pid
    patch(h, P, '__init__', init)
    if hasattr(P, '_handle_exitstatus'):
        patch(h, P, '_handle_exitstatus', status)

    def wait(orig):
        slow = blocking('child', 'subprocess', what)(orig)

        def wait(self, *a, **k):  # `run` calls it once more after the child has ended: that is no second wait, however long a busy machine takes for it
            return (slow if self.returncode is None else orig)(self, *a, **k)
        return wait
    patch(h, P, 'wait', wait)
    patch(h, P, 'communicate', blocking('child', 'subprocess', what))
    attempt(h, hook_pipes, h, m, what)


def hook_pipes(h, m, what):
    """A read from the pipe of a child waits for the child. The file is C code that nobody can patch, so Popen opens a subclass of it."""
    io = m.io
    reads = blocking('child', 'subprocess', what)

    class Pipe(io.FileIO):
        pid = -1
        readinto = reads(io.FileIO.readinto)
        read = reads(io.FileIO.read)
        readall = reads(io.FileIO.readall)

    class IO:
        """The module io, as subprocess sees it."""
        def __getattr__(self, name):
            return getattr(io, name)

        def open(self, file, mode='r', buffering=-1, *a, **k):
            if mode != 'rb' or not isinstance(file, int) or a or k:
                return io.open(file, mode, buffering, *a, **k)
            raw = Pipe(file)
            return raw if buffering == 0 else io.BufferedReader(raw, buffering if buffering > 1 else io.DEFAULT_BUFFER_SIZE)
    m.io = IO()
    patched.setdefault(h, []).append((m, 'io', io))


# ---------------------------------------------------------------- network and databases

def url_of(url):
    s = str(url).split('?', 1)[0].split('#', 1)[0]
    s = s.split('://', 1)[-1]
    host, slash, path = s.partition('/')
    return host.rsplit('@', 1)[-1] + slash + path


def hook_socket(m):
    h, S = 'socket', m.socket

    def lookup(orig):
        blocked = blocking('dns', 'getaddrinfo', lambda a, k: str(a[0] if a else k.get('host')))(orig)

        def getaddrinfo(*a, **k):
            found = blocked(*a, **k)
            try:
                host = a[0] if a else k.get('host')
                if isinstance(host, str) and len(hosts) < 10_000:
                    for f in found:
                        hosts.setdefault(f[4][0], host)
            except Exception as e:
                gap(f'getaddrinfo: {e!r}')
            return found
        return getaddrinfo
    patch(h, m, 'getaddrinfo', lookup)

    def peer(a, k):
        try:
            return address(a[0].getpeername())
        except OSError:
            return 'a socket'

    def only_blocking(type_, detail):
        def make(orig):
            slow = blocking('net', type_, detail, True)(orig)

            def call(self, *a):
                return orig(self, *a) if self.gettimeout() == 0 else slow(self, *a)
            return call
        return make
    for name in ('recv', 'recv_into', 'recvfrom', 'send', 'sendall'):
        patch(h, S, name, only_blocking(f'socket {name}', peer))
    patch(h, S, 'connect', only_blocking('connect', lambda a, k: 'connect to ' + address(a[1])))
    patch(h, S, 'accept', only_blocking('accept', lambda a, k: 'a new connection'))


def hook_ssl(m):
    def host(a, k):
        try:
            return a[0].server_hostname or address(a[0].getpeername())
        except Exception:
            return 'a TLS socket'
    for name in ('read', 'do_handshake'):
        patch('ssl', m.SSLSocket, name, blocking('net', f'TLS {name}', host))


def ready_what(fds):
    """What a `select` waits for. A pipe has a process at its other end, so another process ends the wait. A socket can have anybody there."""
    try:
        fds = [f if isinstance(f, int) else f.fileno() for f in fds]
        if fds and len(fds) < 20 and all(stat.S_ISFIFO(os.fstat(f).st_mode) for f in fds):
            return 'input from another process'
    except Exception:
        pass  # closed in the meantime
    return 'whichever socket is ready first'


def hook_selectors(m):
    for name in ('SelectSelector', 'PollSelector', 'EpollSelector', 'KqueueSelector', 'DevpollSelector'):
        cls = getattr(m, name, None)
        if cls is not None and 'select' in cls.__dict__:
            patch('selectors', cls, 'select', blocking('other', 'select', lambda a, k: ready_what(a[0].get_map() or ()), True))


def hook_poll(m):
    # socketserver waits here. That wait is not a step of the recording, but another thread can run in it.
    if VARS and hasattr(m, '_PollLikeSelector'):
        patch('selectors', m._PollLikeSelector, 'select', parked)


def hook_select(m):
    patch('select', m, 'select', blocking('other', 'select', lambda a, k: ready_what(() if a[1] or a[2] else a[0]), True))


def is_local(host):
    """Only a program on this machine can hold a recorder. No other host gets the header."""
    return str(host).strip('[]').lower() in ('localhost', '::1') or str(host).startswith('127.')


def hook_http_client(m):
    h, C = m.__name__, m.HTTPConnection

    @safe
    def asks(self, method, url):
        path = url_of(url).partition('/')[2] if '://' in url else url.split('?', 1)[0].lstrip('/')
        self._perfly = [f'{method} {self.host}/{path}', False]

    @safe
    def pass_root(self):
        mine = note_of(self)
        if mine and not mine[1] and is_local(self.host):
            mine[1] = True
            self.putheader(HEADER, ref(here()))

    def putrequest(orig):
        def putrequest(self, method, url, *a, **k):
            asks(self, method, url)
            return orig(self, method, url, *a, **k)
        return putrequest

    def putheader(orig):
        def putheader(self, header, *values):
            mine = note_of(self)
            if mine and (header if isinstance(header, str) else header.decode('latin-1')).lower() == HEADER:
                mine[1] = True
            return orig(self, header, *values)
        return putheader

    def endheaders(orig):
        def endheaders(self, *a, **k):
            pass_root(self)
            return orig(self, *a, **k)
        return endheaders
    patch(h, C, 'putrequest', putrequest)
    patch(h, C, 'putheader', putheader)
    patch(h, C, 'endheaders', endheaders)
    patch(h, C, 'getresponse', blocking('net', 'http.client', lambda a, k: (note_of(a[0]) or ['a response'])[0]))


def hook_urllib(m):
    def what(a, k):
        r = a[1]
        return f'GET {url_of(r)}' if isinstance(r, str) else f'{r.get_method()} {url_of(r.full_url)}'
    patch(m.__name__, m.OpenerDirector, 'open', blocking('net', 'urllib', what))


def hook_requests(m):
    patch(m.__name__, m.Session, 'send', blocking('net', 'requests', lambda a, k: f'{a[1].method} {url_of(a[1].url)}'))


def hook_httpx(m):
    def what(a, k):
        r = a[1] if len(a) > 1 else k['request']
        return f'{r.method} {url_of(r.url)}'

    def header(a, k):
        r = a[1] if len(a) > 1 else k['request']
        if is_local(r.url.host):
            r.headers.setdefault(HEADER, ref(here()))

    def send(orig):
        slow = blocking('net', 'httpx', what)(orig)

        def send(self, *a, **k):
            try:
                header((self, *a), k)
            except Exception as e:
                gap(f'httpx: {e!r}')
            return slow(self, *a, **k)
        return send
    patch('httpx', m.Client, 'send', send)
    patch('httpx', m.AsyncClient, 'send', labelled('net', 'httpx', what, header))


def sql(a, k):
    q = a[1] if len(a) > 1 else k.get('query') or k.get('sql') or ''
    if not isinstance(q, str):
        q = q.decode(errors='replace') if isinstance(q, bytes) else q.as_string(None) if hasattr(q, 'as_string') else str(q)
    return ' '.join(q.split())[:2000]


def hook_sqlite(m):
    """The classes of sqlite3 cannot change, so `connect` returns a subclass that times its calls."""
    db = functools.partial(blocking, 'db', 'sqlite3')
    last = weak_dict()

    def note(fn):
        def call(self, *a, **k):
            try:
                last[self] = sql((self, *a), k)
            except Exception:
                pass
            return fn(self, *a, **k)
        return call

    def cursor_class(base):
        return type(base.__name__, (base,), {'__module__': base.__module__, '__qualname__': base.__qualname__, **{
            n: note(db(sql)(getattr(base, n))) for n in ('execute', 'executemany', 'executescript')}, **{
            n: db(lambda a, k: last.get(a[0], 'fetch'))(getattr(base, n)) for n in ('fetchone', 'fetchmany', 'fetchall')}})
    Cursor = cursor_class(m.Cursor)
    made = {}

    def connection_class(base):
        if base not in made:
            def cursor(self, factory=Cursor):
                return base.cursor(self, factory)
            # `Connection.execute` makes its cursor in C, so it must go through ours.
            made[base] = type(base.__name__, (base,), {
                '__module__': base.__module__, '__qualname__': base.__qualname__, 'cursor': cursor,
                **{n: (lambda n: lambda self, *a: getattr(self.cursor(), n)(*a))(n) for n in ('execute', 'executemany', 'executescript')},
                'commit': db(lambda a, k: 'COMMIT')(base.commit), '__exit__': db(lambda a, k: 'COMMIT')(base.__exit__),
                'rollback': db(lambda a, k: 'ROLLBACK')(base.rollback)})
        return made[base]

    def connect(orig):
        def connect(*a, **k):
            try:
                base = k.get('factory', m.Connection)
                if len(a) <= 5 and isinstance(base, type) and issubclass(base, m.Connection):
                    k['factory'] = connection_class(base)
            except Exception as e:
                gap(f'sqlite3: {e!r}')
            return orig(*a, **k)
        return connect
    original = m.connect
    patch('sqlite3', m, 'connect', connect)
    if getattr(m, 'dbapi2', None) is not None and m.dbapi2.connect is original:
        patch('sqlite3', m.dbapi2, 'connect', lambda o: m.connect)


def weak_dict():
    from weakref import WeakKeyDictionary
    return WeakKeyDictionary()


def hook_psycopg(m):
    commit = lambda word: lambda a, k: word
    for name in ('execute', 'executemany'):
        for cls, wrap in ((m.Cursor, blocking), (m.AsyncCursor, labelled)):
            patch('psycopg', cls, name, wrap('db', 'psycopg', sql))
    for name in ('commit', 'rollback'):
        patch('psycopg', m.Connection, name, blocking('db', 'psycopg', commit(name.upper())))
        patch('psycopg', m.AsyncConnection, name, labelled('db', 'psycopg', commit(name.upper())))


def hook_asyncpg(m):
    from asyncpg.connection import Connection
    from asyncpg.prepared_stmt import PreparedStatement
    for name in ('execute', 'executemany', 'fetch', 'fetchrow', 'fetchval'):
        patch('asyncpg', Connection, name, labelled('db', 'asyncpg', sql))
    for name in ('fetch', 'fetchrow', 'fetchval', 'executemany'):
        patch('asyncpg', PreparedStatement, name, labelled('db', 'asyncpg', lambda a, k: ' '.join(a[0].get_query().split())[:2000]))


def limiter(self):
    res = Res('threads', '', int(min(self.total_tokens, 1e6)), 'anyio worker threads')
    set_note(self, res)
    return res


def hook_anyio(m):
    """Starlette and FastAPI run a plain `def` route in a thread. anyio lets 40 run at once; the rest wait here."""
    L = m.CapacityLimiter

    def acquire(orig):
        async def acquire_on_behalf_of(self, borrower):
            res = note_of(self)
            if res is None:
                res = limiter(self)
            t0 = now()
            waits = self.available_tokens <= 0
            if waits:
                res.contend()
            await orig(self, borrower)
            ts = state()
            res.grant(t0, ts.settled if waits and ts.settled >= t0 else now(), waits, key=id(borrower), link=waits)
        return acquire_on_behalf_of

    def release(orig):
        def release_on_behalf_of(self, borrower):
            res = note_of(self)
            if res is not None:
                res.release(now(), key=id(borrower))
            return orig(self, borrower)
        return release_on_behalf_of
    patch('anyio', L, 'acquire_on_behalf_of', acquire)
    patch('anyio', L, 'release_on_behalf_of', release)


def not_seen(line, mixes=False):
    """`mixes`: it switches between events inside one run, so nobody can say what a run did."""
    def hook(m):
        gap(line)
        perfly_vars.strange[0] |= mixes
    return hook


HOOKS = {
    'asyncio': hook_asyncio,
    'concurrent.futures.thread': hook_thread_pool,
    'concurrent.futures.process': hook_process_pool,
    'multiprocessing.process': hook_mp_process,
    'multiprocessing.queues': hook_mp_queues,
    'multiprocessing.forkserver': hook_mp_server,
    'multiprocessing.connection': hook_mp_connection,
    'multiprocessing.pool': not_seen('Jobs of a multiprocessing.Pool are not linked to the code that asked for them.'),
    'subprocess': hook_subprocess,
    'socket': hook_socket,
    'ssl': hook_ssl,
    'select': hook_select,
    'selectors': lambda m: (hook_selectors(m), hook_poll(m)),
    'http.client': hook_http_client,
    'http.server': hook_http_server,
    'urllib.request': hook_urllib,
    'requests.sessions': hook_requests,
    'httpx': hook_httpx,
    'sqlite3': hook_sqlite,
    'psycopg': hook_psycopg,
    'asyncpg': hook_asyncpg,
    'psycopg2': not_seen('Queries of psycopg2 are not seen: its classes are written in C.'),
    'anyio._backends._asyncio': hook_anyio,
    'uvicorn.config': hook_uvicorn,
    'starlette.applications': hook_starlette,
    'flask.app': hook_wsgi_class('Flask'),
    'django.core.handlers.wsgi': hook_wsgi_class('WSGIHandler'),
    'gunicorn.app.base': hook_gunicorn,
    'aiohttp.web': not_seen('Requests to an aiohttp server are not roots.'),
    'gevent': not_seen('gevent switches greenlets inside one thread: their waits are not seen.', True),
    'trio': not_seen('The tasks of trio are not seen.', True),
    'nest_asyncio': not_seen('nest_asyncio runs a loop inside a callback: the times of the outer callback are wrong.', True),
}


def hook_time():
    def sleep(orig):
        orig = parked(orig)

        def sleep(seconds, /):
            try:
                ts = tls.state
            except AttributeError:
                return orig(seconds)
            if ts.hide or not ts.running:
                return orig(seconds)
            t0 = now()
            ts.hide = True
            try:
                return orig(seconds)
            finally:
                ts.hide = False
                waited(ts, t0, TIMER, 'time.sleep', delay=round(float(seconds) * 1e6) if isinstance(seconds, (int, float)) else -1)
        return sleep
    patch('time.sleep', time, 'sleep', sleep)


def hook_os():
    def waitpid(orig):
        slow = blocking('child', 'subprocess', lambda a, k: children.get(a[0], ('a child process',))[0], True)(orig)

        def waitpid(pid, options, /):
            return slow(pid, options) if options == 0 else orig(pid, options)
        return waitpid
    patch('os.waitpid', os, 'waitpid', waitpid)

    def waitid(orig):  # asyncio uses it from 3.15 on
        slow = blocking('child', 'subprocess', lambda a, k: children.get(a[1], ('a child process',))[0], True)(orig)

        def waitid(idtype, id, options, /):
            return orig(idtype, id, options) if options & os.WNOHANG else slow(idtype, id, options)
        return waitid
    if hasattr(os, 'waitid'):
        patch('os.waitid', os, 'waitid', waitid)

    def exit_(orig):
        def _exit(status):
            dump()
            orig(status)
        return _exit
    patch('os._exit', os, '_exit', exit_)

    def fork(orig):
        def fork():
            pid = orig()
            if pid:
                start_sampler()
            return pid
        return fork
    if hasattr(os, 'fork'):
        patch('os.fork', os, 'fork', fork)
        os.register_at_fork(before=before_fork, after_in_child=after_fork)


# ---------------------------------------------------------------- garbage collection and samples

def on_gc(phase, info):
    if phase == 'start':
        gc_start[0] = now()
    elif gc_start[0]:
        t0, t1 = gc_start[0], now()
        gc_start[0] = 0
        ts = getattr(tls, 'state', None)  # none on the sampler's thread
        if ts is not None and t1 - t0 >= 20:
            pauses.append((ts.tid, t0, t1, f"generation {info['generation']}, {info['collected']} objects freed"))


gc_start = [0]
sampling = [None]  # the lock that wakes the sampler to stop it


def thread_clock():
    """A function that gives the CPU time of a thread, in microseconds, or None."""
    if hasattr(time, 'pthread_getcpuclockid'):
        return lambda ident: time.clock_gettime_ns(time.pthread_getcpuclockid(ident)) // 1000
    if sys.platform != 'darwin':
        return None
    import ctypes as c
    lib = c.PyDLL(None)
    lib.pthread_mach_thread_np.argtypes, lib.pthread_mach_thread_np.restype = [c.c_void_p], c.c_uint
    info, size = (c.c_int * 10)(), c.c_uint(10)

    def cpu(ident):
        size.value = 10
        if lib.thread_info(lib.pthread_mach_thread_np(ident), 3, info, c.byref(size)):  # THREAD_BASIC_INFO
            raise OSError('thread_info')
        return (info[0] + info[2]) * 1_000_000 + info[1] + info[3]
    return cpu


def resident():
    """A function that gives the bytes of this process in RAM, or None."""
    if sys.platform.startswith('linux'):
        page = os.sysconf('SC_PAGE_SIZE')
        f = open('/proc/self/statm', 'rb', buffering=0)

        def rss():
            f.seek(0)
            return int(f.read(200).split()[1]) * page
        return rss
    if sys.platform != 'darwin':
        return None
    import ctypes as c
    lib = c.PyDLL(None)
    me = c.c_uint.in_dll(lib, 'mach_task_self_')
    info, size = (c.c_uint64 * 64)(), c.c_uint()

    # macOS compresses memory that is not in use, and the resident size leaves that out: it falls when the program let go of nothing. The
    # footprint has it, and it is what Activity Monitor shows.
    def footprint():
        size.value = 38
        if lib.task_info(me, 22, info, c.byref(size)) or size.value < 38:  # TASK_VM_INFO, up to phys_footprint
            raise OSError('task_info')
        return info[18]

    def rss():
        size.value = 12
        if lib.task_info(me, 20, info, c.byref(size)):  # MACH_TASK_BASIC_INFO
            raise OSError('task_info')
        return info[1]
    try:
        if footprint() > 0:
            return footprint
    except OSError:
        pass
    return rss


# The sampler needs the GIL to look. After its sleep it waits for it up to the switch interval of Python (5 ms), unless the program lets it go first.
# So nearly each look fell on a call that lets the GIL go, and that call got the time of the code around it: see patients/shares.py. Now it asks for the
# GIL at once, and at times that do not follow from when it got it. Many busy threads would then take the GIL from each other all the time, so with more
# than one the interval stays as the program has it.
#
# A thread that waits for the GIL wakes at each interval to ask again. That costs a part of a core while a long call keeps the GIL, or while the thread that
# has it gets no core from the system. So the interval grows when the sampler used too much of the CPU, and goes back when it did not.
AT_ONCE, SLOWEST = 1e-6, 1e-3
ALONE = 20  # looks: how long no other thread used the CPU
DEAR, CHEAP = 0.05, 0.015  # the CPU of the sampler, as a part of that of the program


class Turns:
    """When the sampler looks, and how fast it gets the GIL."""
    def __init__(self):
        self.next, self.seed, self.theirs, self.ours, self.alone, self.shared = clock(), os.getpid(), sys.getswitchinterval(), None, 0, 0
        self.all, self.seen = 0, (clock(), time.process_time_ns())
        self.at, self.own, self.program, self.looks = AT_ONCE, time.thread_time_ns(), 0, 0

    def wait(self):
        """Seconds to the next look. The looks are from half to one and a half times the pace apart, in an order of our own, since the program can have
        seeded `random`. One that is over while a long call kept the GIL is not made later: then that call would have the time before it too."""
        t = clock()
        if self.next <= t:
            self.due()
        return (self.next - t) / 1e9

    def due(self):
        """When this look was to be made, or the last one that is over by now, in the time of the recording."""
        t = clock()
        late = t - self.next
        while self.next <= t:
            late = t - self.next
            self.seed = (self.seed * 1103515245 + 12345) & 0x7fffffff
            self.next += int(SAMPLE_S * 1e9 * (0.5 + self.seed / 0x7fffffff))
        return now() - max(0, late) // 1000

    def busy(self, threads, cpu):
        """How many threads used the CPU since the look before, and how much in us."""
        self.program += cpu
        self.looks += 1
        if self.looks >= 10:
            own, before = time.thread_time_ns(), self.own
            part = (own - before) / 1000 / max(self.program, 1000)
            at = min(SLOWEST, self.at * 5) if part > DEAR else max(AT_ONCE, self.at / 5) if part < CHEAP else self.at
            if at != self.at:
                self.give(False)
                self.at = at
            self.own, self.program, self.looks = own, 0, 0
        if threads > 1:
            self.alone = 0
        else:
            self.alone += 1
        self.count()
        self.give(self.alone >= ALONE)

    def count(self):
        """The CPU time of Python since the last call, and how much of it was while threads shared the GIL. By the clock of the process: with the interval of the program,
        a look can come so late that the threads have ended, and then no look has their time. One thread at a time has the GIL, so it is at most the time that passed."""
        t, used = clock(), time.process_time_ns()
        part = min(t - self.seen[0], used - self.seen[1]) // 1000
        self.seen = t, used
        self.all += part
        if self.alone < ALONE:
            self.shared += part

    def give(self, at_once):
        has = sys.getswitchinterval()
        if self.ours is None or has != self.ours:
            self.theirs, self.ours = has, None  # the program has set it
        if at_once and self.ours is None:
            sys.setswitchinterval(self.at)
            self.ours = sys.getswitchinterval()
        elif not at_once and self.ours is not None:
            sys.setswitchinterval(self.theirs + 5e-7)  # Python cuts it to whole us, so without the half it gets shorter each time
            self.ours = None


def sampler(wake, gone):
    me = _thread.get_ident()
    turns = Turns()
    turns.alone = ALONE
    try:
        try:
            cpu = thread_clock()
        except Exception as e:
            cpu = None
            gap(f'This Python cannot read the CPU time of a thread ({e!r}): samples count time, not CPU.')
        try:
            rss = ram[0] = resident()
        except Exception as e:
            rss = None
            gap(f'This Python cannot read its memory: {e!r}')
        lengths, unknown = VARS, set()
        turns.give(True)
        while not wake.acquire(True, turns.wait()):
            frames = sys._current_frames()  # first: what comes after can let the program go on
            unknown, had = {i for i in frames if i not in live and i != me}, unknown
            if unknown & had:  # not only one that starts now
                perfly_vars.strange[0] = True
            busy, due, spent = 0, turns.due(), 0
            for ident, f in frames.items():
                ts = live.get(ident)
                if ts is None or ident == me:
                    continue
                t = now()
                used = None
                if cpu:
                    try:
                        used = cpu(ident)
                    except OSError:
                        pass
                own = ts.ours + (used * 1000 - ts.working if ts.working and used is not None else 0)
                before, since = ts.cpu, ts.sampled
                spent += used - before if used is not None and before is not None else 0
                if ts.running and max(since, ts.t0) < due < t:  # what came after it is a part of the next look
                    if used is not None and before is not None:
                        used = before + (used - before) * (due - since) // (t - since)
                    t = due
                ts.cpu, ts.sampled = used, t
                busy += used is None or before is not None and used - before > 100
                if not ts.running or (ts.hide and not ts.loop):
                    ts.told = own
                    continue
                span = t - max(since, ts.t0)
                if span <= 0:
                    continue
                work = span if used is None or before is None else min(span, max(0, used - before))
                s = stack(f)
                idle = span - work if span - work >= 1000 else 0
                # Our own work is told by the CPU clock and not by where the look fell: a look falls more often on a call that lets the GIL go.
                mine = min(work, max(0, own - ts.told) // 1000)
                ts.told += mine * 1000
                if mine:
                    ours.extend((ts.tid, t - idle, mine))
                if span > idle + mine:
                    samples.extend((ts.tid, t - idle - mine, span - idle - mine, s, 0))
                if idle:
                    samples.extend((ts.tid, t, idle, s, 1))
            del frames, f
            turns.busy(busy, spent)
            if rss:
                readings.extend((now(), rss()))
            if lengths:
                try:
                    perfly_vars.look(now())
                except Exception as e:
                    lengths = False
                    gap(f'The lengths of variables are not read any more: {type(e).__name__}')
            perfly_disk.poll(now())
            perfly_cores.look(now())
    except Exception as e:
        gap(f'The sampler stopped: {e!r}')
    finally:
        turns.give(False)
        turns.count()
        if turns.shared > 0.05 * turns.all:
            gap('More than one thread used the CPU at the same time. There, the samples of Python lean to calls that let the GIL go, such as `os.urandom` or a read of a file, so these can have a larger share than is true.')
        gone.release()


def start_sampler():
    if sampling[0] is None and not dumped and SAMPLE_S > 0:
        wake, gone = _thread.allocate_lock(), _thread.allocate_lock()
        wake.acquire()
        gone.acquire()
        sampling[0] = [wake, gone, None]
        try:
            try:
                sampling[0][2] = _thread.start_joinable_thread(functools.partial(sampler, wake, gone), daemon=True)
            except (AttributeError, TypeError):
                start_thread(sampler, (wake, gone))
        except RuntimeError as e:
            sampling[0] = None
            gap(f'No samples: {e}')


def stop_sampler():
    if sampling[0]:
        wake, gone, handle = sampling[0]
        sampling[0] = None
        wake.release()
        if gone.acquire(True, 1):
            if handle is not None:
                handle.join(1)
            else:
                _sleep(.001)  # the thread still has a few instructions to go, and a fork counts it


# ---------------------------------------------------------------- fork, signals, exit

forked = ['']


def before_fork():
    stop_sampler()  # Python warns when a process with a second thread forks
    try:
        forked[0] = ref(here())
    except Exception:
        forked[0] = ''


@safe
def after_fork():
    """A new process: forget what the parent recorded."""
    global lock, dumped, START, tls, PARENT
    PARENT = os.getppid()
    lock = _thread.RLock()  # a garbage collection or a signal can enter the recorder again
    tls = _thread._local()
    dumped = False
    START = now()
    for a in (nodes, fixes, runs, holds, samples, ours, pauses, readings, spans, roots, states, *messages.values()):
        del a[:]
    perfly_vars.forget()
    perfly_disk.forget()
    perfly_cores.start(START)
    for d in (running, open_holds, live, pend, readers, infos, children, parents):
        d.clear()
    node_base[0] = next(node_ids)
    ROOT.set(CMD)
    cmd.update(index=None, parent=forked[0])
    first_run()
    start_sampler()


def first_run():
    ts = state()
    cmd['first'] = node(ENTRY, 'program', START, -1, -1, CMD, -1)
    begin(ts, cmd['first'], CMD, START)
    running.add(ts)


def hook_signals():
    """SIGTERM ends Python without an exit handler. Write the file first, then die of the same signal. The handlers of the program are seen too."""
    import signal
    if threading.current_thread() is not threading.main_thread():
        return
    S = signal.SIGTERM

    def on_term(signum, frame):
        dump(True)
        real(S, signal.SIG_DFL)
        os.kill(os.getpid(), S)
    real, read = signal.signal, signal.getsignal

    def shown(handler):
        return signal.SIG_DFL if handler is on_term else handler.fn if type(handler) is Handler else handler

    def set_signal(orig):
        def signal_(signum, handler):
            if VARS and callable(handler) and handler is not signal.default_int_handler:
                handler = Handler(handler)
            return shown(orig(signum, on_term if ends and signum == S and handler == signal.SIG_DFL else handler))
        return signal_
    ends = read(S) == signal.SIG_DFL
    if ends:
        real(S, on_term)
    patch('signal', signal, 'signal', set_signal)
    patch('signal', signal, 'getsignal', lambda orig: lambda signum: shown(orig(signum)))


installed = [False]


def install():
    if installed[0]:
        return
    installed[0] = True
    if sys.version_info < (3, 11):
        return
    if hasattr(sys, '_is_gil_enabled') and not sys._is_gil_enabled():
        gap('This Python runs without the GIL. The recorder is not tested there.')
    first_run()
    attempt('threading', hook_threading)
    attempt('time.sleep', hook_time)
    attempt('The disk', perfly_disk.start, sys.modules[__name__])
    attempt('os', hook_os)
    attempt('signal', hook_signals)
    hooks = {}
    for name, hook in HOOKS.items():
        if name in sys.modules:
            attempt(name, hook, sys.modules[name])
        else:
            hooks[name] = hook
    sys.meta_path.insert(0, Finder(hooks))
    gc.callbacks.append(on_gc)
    atexit.register(dump)
    start_sampler()


# ---------------------------------------------------------------- the file

def frame_kind(path):
    if path == '' or path.startswith('<'):
        return 'sys'
    if 'site-packages' in path or 'dist-packages' in path:
        return 'lib'
    return 'sys' if path.startswith(STD) else 'own'


def line_at(code, lasti):
    line = code.co_firstlineno
    for a, b, n in code.co_lines():
        if a <= lasti < b:
            return n or line
    return line


def site_name(entry):
    name, site, fallback, _, _ = entry
    if name or not site:
        return name or fallback
    code, lasti = site
    line = line_at(code, lasti)
    where = f'{os.path.basename(code.co_filename)}:{line}'
    try:
        import linecache
        source = linecache.getline(code.co_filename, line)
        left, eq, _ = source.partition('=')
        if source.lstrip().startswith(('with ', 'async with ')) and ' as ' in source:
            left, eq = source.rpartition(' as ')[2].rstrip().rstrip(':'), '='
        left = left.split(':')[0].strip()
        if eq and left and all(part.strip().replace('.', '').replace('_', '').isalnum() for part in left.split(',')):
            return f'{left} ({where})'
    except Exception:
        pass
    return f'{fallback} ({where})'


def ending():
    """Whether perfly is ending the program: it makes this file before it sends the signal."""
    return os.path.exists(os.path.join(OUT, 'stopping'))


def dump(told=False):
    """`told`: by a signal, which then ends this process. Write the file once. Later events are lost, which only a signal or os._exit can cause."""
    if dumped or not OUT:
        return
    if cmd['name'] is None and SERVER:
        return  # see hook_mp_server
    first = FIRST and os.getpid() == PID
    if first and told or threading.current_thread() is not threading.main_thread():
        return save(first)
    # perfly tells all processes to stop, and then the parent of this one tells it too. It ends after its file is written.
    # The first process can be at its end when perfly tells it to stop, and must keep its exit code. A second signal ends it.
    import signal

    def again(*a):
        if first:
            signal.signal(signal.SIGTERM, signal.SIG_DFL)
    try:
        old = signal.signal(signal.SIGTERM, again)
    except ValueError:  # another interpreter in this process
        old = None
    try:
        save(first)
    finally:
        if old is not None:
            signal.signal(signal.SIGTERM, old)


def save(first):
    global dumped
    dumped = True
    # Another process can wait for the end of this one, and a walk would make it wait longer. So a child walks only when perfly ends all.
    try:
        stop_sampler()
        stopped = ending()
        walks = VARS and (first or stopped)
        if walks:
            perfly_vars.announce(OUT)
        end = write(VARS and not walks)
    except Exception as e:
        sys.stderr.write(f'perfly: no recording of process {os.getpid()}: {e!r}\n')
        return
    if walks:
        perfly_vars.write(OUT, end, stopped)  # after the recording is safe: a second signal can end the first process in the walk


def write(unread):
    import json
    end = now()
    try:
        perfly_disk.stop(end)
    except Exception as e:
        gap(f'The disk: the last look at the files failed: {e!r}')
    if VARS and ram[0]:
        readings.extend((end, ram[0]()))  # the RAM at the moment of which the variables are read
    me = state()
    last = me.node if me.node >= 0 else me.last
    for ts in list(states):
        if ts.running:
            t0 = ts.t0
            runs.extend((ts.node, ts.tid, t0, max(end, t0), ts.turn))
        flush(ts)
    for hold, (res, o) in list(open_holds.items()):
        holds.extend((hold, res, o[2], o[0], o[1], -1, o[4]))

    if cmd['index'] is not None or not roots:
        r = Root('command', cmd['name'] or SERVER and 'server of multiprocessing' or command([a.rstrip('/').rsplit('/', 1)[-1] for a in sys.orig_argv])[0][:120], START, cmd['first'])
        r.t1, r.last = end, last
        r.failed = getattr(sys, 'last_value', None) is not None
        if cmd['index'] is None:
            cmd['index'] = 0
            roots.append(r)
        else:
            roots[cmd['index']] = r
        if cmd['parent']:
            parents[cmd['index']] = cmd['parent']
    top = cmd['index'] if cmd['index'] is not None else -1

    def root(i):
        return top if i == CMD else i if 0 <= i < len(roots) else -1

    rows = {}
    for i in range(0, len(nodes) - WIDTH + 1, WIDTH):
        rows[nodes[i]] = nodes[i:i + WIDTH]
    for i in range(0, len(fixes) - 2, 3):
        row = rows.get(fixes[i])
        if row is not None:
            row[fixes[i + 1]] = fixes[i + 2]
    order = sorted(rows)
    if order and order[-1] - node_base[0] >= MAX_NODES - 1:
        gap(f'The recording is full: nothing after the first {MAX_NODES:,} steps is kept.')
    at = {n: i for i, n in enumerate(order)}
    hold_rows = sorted((holds[i:i + 7] for i in range(0, len(holds), 7)), key=lambda h: h[3])
    hold_at = {h[0]: i for i, h in enumerate(hold_rows)}

    frames, frame_at, out_stacks, stack_at = [], {}, [], {}
    keys = {s: key for key, s in stacks.items()}

    def frame(i, lasti):
        code = codes[i]
        key = (i, line_at(code, lasti))
        if key not in frame_at:
            frame_at[key] = len(frames)
            f = {'name': code.co_qualname, 'file': code.co_filename, 'line': key[1], 'kind': frame_kind(code.co_filename)}
            if code.co_name.startswith('<') and code.co_name != '<module>':
                f['def'] = code.co_firstlineno
            frames.append(f)
        return frame_at[key]

    def stack_of(s, off=0):
        if s < 0 or not keys.get(s):
            return -1
        if (s, off) not in stack_at:
            key = keys[s]
            ids = [frame(key[j], key[j + 1]) for j in range(len(key) - 2, -1, -2)]
            if off:
                if OFF_CPU not in frame_at:
                    frame_at[OFF_CPU] = len(frames)
                    frames.append({'name': OFF_CPU, 'file': '', 'line': 0, 'kind': 'sys'})
                ids.append(frame_at[OFF_CPU])
            stack_at[s, off] = len(out_stacks)
            out_stacks.append(ids)
        return stack_at[s, off]

    names = {i: s for s, i in strings.items()}
    io_names = {i: key for key, i in ios.items()}
    out_nodes = []
    for n in order:
        r = rows[n]
        o = {'kind': KINDS[r[KIND]], 'type': names.get(r[TYPE], ''), 'init': r[INIT], 'creator': at.get(r[CREATOR], -1), 'trigger': at.get(r[TRIGGER], -1),
             'root': root(r[ROOTCOL]), 'stack': stack_of(r[STACK]), 'settled': r[SETTLED], 'settler': at.get(r[SETTLER], -1), 'delay': r[DELAY]}
        if r[IOCOL] in io_names:
            kind, detail, pid = io_names[r[IOCOL]]
            o['io'] = {'kind': kind, 'detail': detail}
            if pid >= 0:
                o['io']['child'] = pid
            if r[DONE] >= 0:
                o['io']['done'] = r[DONE]
        if r[HOLD] in hold_at:
            o['hold'] = hold_at[r[HOLD]]
        out_nodes.append(o)
    out_runs = sorted((runs[i:i + 5] for i in range(0, len(runs), 5)), key=lambda r: (r[1], r[2], r[3]))
    out_samples = sorted((samples[i:i + 5] for i in range(0, len(samples), 5)), key=lambda s: (s[0], s[1]))
    out_roots = []
    for r in roots:
        if r is None:
            r = Root('command', '', START, -1)
        if r.scope:
            name_asgi(r)
        out_roots.append({'kind': r.kind, 'name': r.name, 't0': r.t0, 't1': r.t1, 'first': at.get(r.first, -1), 'last': at.get(r.last, -1),
                          'failed': bool(r.failed), 'attrs': r.attrs, 'parent': -1})
    for pid, (line, is_python) in children.items():
        if is_python and not any(os.path.exists(os.path.join(OUT, f'proc-{pid}.json{z}')) for z in ('', '.gz')):
            gap(f'The Python child {pid} left no recording: {line[:120]}')
    try:
        perfly_disk.write_file(OUT, os.getpid(), stack_of, at, root)
    except Exception as e:
        gap(f'The disk that this process took is not known: {e!r}')
    gaps.update(perfly_disk.gaps)
    perfly_vars.stop()
    if perfly_vars.failed[0]:
        gap(f'Which event filled a variable is not known any more after an error: {perfly_vars.failed[0]}')
    out = {
        'pid': os.getpid(), 'ppid': PARENT, 'argv': sys.orig_argv, **NOTED, 'start': START, 'end': end, 'gaps': list(gaps),
        'parents': {str(k): v for k, v in parents.items()},
        'messages': {k: [(m[0], m[1], at.get(m[2], -1), *m[3:]) for m in list(v)] for k, v in messages.items()},
        'threads': [{'name': ts.name or f'thread {ts.tid}', 'pid': os.getpid(), 'runtime': 'python', 'loop': ts.isloop} for ts in states],
        'roots': out_roots,
        'nodes': out_nodes,
        'runs': [{'node': at[r[0]], 'thread': r[1], 't0': r[2], 't1': r[3], 'turn': r[4]} for r in out_runs if r[0] in at],
        'resources': [{'name': site_name(r), 'kind': r[3], 'capacity': r[4]} for r in resources],
        'holds': [{'resource': h[1], 'root': root(h[2]), 'request': h[3], 'grant': h[4], 'release': h[5], 'stack': stack_of(h[6])} for h in hold_rows],
        'pauses': [{'thread': p[0], 'kind': 'gc', 't0': p[1], 't1': p[2], 'detail': p[3]} for p in sorted(pauses)],
        'spans': [{'name': s[0], 'root': root(s[1]), 'parent': -1, 'node': at.get(s[2], -1), 't0': s[3], 't1': s[4], 'attrs': s[5]} for s in spans],
        'samples': [{'thread': s[0], 't': s[1], 'us': s[2], 'stack': stack_of(s[3], s[4])} for s in out_samples],
        'memory': [{'thread': 0, 't': readings[i], 'rss': readings[i + 1], 'heap': -1, 'buffers': -1} for i in range(0, len(readings), 2)] if states else [],
        'recorder': [{'thread': ours[i], 't': ours[i + 1], 'us': ours[i + 2]} for i in range(0, len(ours), 3)],
        'allocs': [],
        'cores': perfly_cores.result(end, OFF),
        'frames': frames, 'stacks': out_stacks,
        **({'unread': True} if unread else {}),
    }
    for s in out['spans']:
        if 'hold' in s['attrs']:
            s['attrs'] = {**s['attrs'], 'hold': hold_at.get(s['attrs']['hold'], -1)}
    path = os.path.join(OUT, f'proc-{os.getpid()}.json')
    os.makedirs(OUT, exist_ok=True)
    with open(path + '.tmp', 'w') as f:
        json.dump(out, f, separators=(',', ':'))
    os.replace(path + '.tmp', path)
    return end
