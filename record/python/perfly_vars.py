"""What the module variables of the program hold at the end, how long its lists and dicts are while it runs, and which run made them longer.

No code of the program runs here: no __getattr__, __repr__, __eq__, __hash__, __len__, __sizeof__ or property of its classes. A size is
what `sys.getsizeof` says. No text and no key of the data leaves this file: only names that are in the code, counts, sizes and places.

An object counts once, for the variable that reaches the most. The result has the shape of `Kept` in src/recording.ts.
"""
import _ast
import _collections
import _thread
import functools
import gc
import itertools
import operator
import os
import signal
import sys
import time
import types

deque = _collections.deque
getsizeof, referents = sys.getsizeof, gc.get_referents  # the program can replace them
clock = time.perf_counter
HERE = os.path.dirname(os.path.abspath(__file__)) + os.sep
STD = os.path.dirname(os.path.abspath(os.__file__)) + os.sep
MODULE_DICT = types.ModuleType.__dict__['__dict__'].__get__
CLASS_DICT, MRO, FLAGS = type.__dict__['__dict__'].__get__, type.__dict__['__mro__'].__get__, type.__dict__['__flags__'].__get__
CLASS_NAME, QUALNAME, SUBCLASSES = type.__dict__['__name__'].__get__, type.__dict__['__qualname__'].__get__, type.__dict__['__subclasses__']
PLAIN = (property, types.GetSetDescriptorType, types.MemberDescriptorType)  # of a class, and no data
WRAPPERS = tuple((t, t.__dict__['__func__'].__get__) for t in (staticmethod, classmethod))
C_METHOD = type(object.__sizeof__)
CACHED = type(functools.lru_cache(len))
# A walk does not go into code, classes or modules.
NOT_DATA = (types.ModuleType, type, types.FunctionType, types.CodeType, types.FrameType, types.BuiltinFunctionType, types.MethodType)
KINDS = ('text', 'objects', 'lists', 'numbers', 'buffers')
KIND_OF = ((str, 0), (bytes, 4), (bytearray, 4), (memoryview, 4), (int, 3), (float, 3), (complex, 3),
           (list, 2), (tuple, 2), (dict, 2), (set, 2), (frozenset, 2), (deque, 2))
LENGTHS = tuple((t, t.__len__) for t in (dict, list, set, deque, tuple, frozenset))
ADDERS = frozenset(('append', 'appendleft', 'add', 'extend', 'update', 'insert', 'setdefault'))
MOST = 30  # variables that are listed
WALL_S = 10  # of the walk in all. Its own limit is of processor time, so a busy machine does not cut it short
POINTS = 1000  # of one length over time
DYNAMIC = 'globals()[…]'  # names that are not in the code are data

# id of a type -> (the type, is data, its kind, how to size one, what gives more of its data). By id: the hash of a class can be code of the program.
facts = {}


def fact(t):
    f = facts.get(id(t))
    if f is None:
        data = not issubclass(t, NOT_DATA) and CLASS_DICT(t).get('__module__') != 'perfly_record'
        kind = next((k for base, k in KIND_OF if issubclass(t, base)), 1)
        f = facts[id(t)] = (t, data, kind, sizer(t), unnamed(t))
    return f


def unnamed(t):
    """A function that gives the data of an object that the collector does not name, or None. For a dict: its keys, when all are texts. For a
    numpy array: the array or buffer that it is a view of, and its objects. These are descriptors in C, so no code of the program runs."""
    if issubclass(t, dict):
        return dict.keys
    numpy = sys.modules.get('numpy')
    if numpy is None or not issubclass(type(numpy), types.ModuleType):
        return None
    d = MODULE_DICT(numpy)
    ndarray, dtype = d.get('ndarray'), d.get('dtype')
    if not any(c is ndarray for c in MRO(t)) or not issubclass(type(dtype), type):
        return None
    base, type_, flat = map(CLASS_DICT(ndarray).get, ('base', 'dtype', 'flat'))
    kind = CLASS_DICT(dtype).get('kind')
    if type(kind) is not types.MemberDescriptorType or {type(x) for x in (base, type_, flat)} != {types.GetSetDescriptorType}:
        return None
    return lambda o: (base.__get__(o), *(flat.__get__(o) if kind.__get__(type_.__get__(o)) == 'O' else ()))


def sizer(t):
    """sys.getsizeof, but not through a __sizeof__ that the program wrote."""
    written = False
    for c in MRO(t):
        own = CLASS_DICT(c).get('__sizeof__')
        if own is None:
            continue
        if type(own) is C_METHOD:
            if not written:
                return getsizeof
            head = 16 if FLAGS(t) & 1 << 14 else 0  # what getsizeof adds for an object that the collector visits
            return lambda o: own(o) + head
        written = True
    return getsizeof


def length(o):
    t = type(o)
    for base, size in LENGTHS:
        if issubclass(t, base):
            return size(o)
    return None


modules = {}  # id(module) -> its __file__, and the path of it when it is the program's, else None


def script(d):
    """The file of __main__, also when Python has taken `__file__` away: it does that when a script has run to its end."""
    loader = d.get('__loader__')
    external = sys.modules.get('_frozen_importlib_external')
    if external is None or type(loader) is not external.SourceFileLoader:
        return None
    return loader.__dict__.get('path')


def spawned(d):
    """The variables of the main file in a process that multiprocessing started. It runs the file, and then makes the module `d` from a copy of the
    variables. The functions use the first ones: what they set with `global`, such as in the initializer of a Pool, is not in `d`."""
    todo = list(d.values())
    for v in todo:  # it grows
        if issubclass(type(v), type):
            own = CLASS_DICT(v)
            if own.get('__module__') == '__mp_main__':
                todo.extend(own.values())
        while type(v) in (types.FunctionType, CACHED):
            if type(v) is types.FunctionType and v.__globals__.get('__name__') == '__mp_main__':
                return v.__globals__
            v = v.__dict__.get('__wrapped__')
    return d


def own_modules():
    """The modules of the program's own files: their variables, their file and their name."""
    for name, m in list(sys.modules.items()):
        if not issubclass(type(m), types.ModuleType):
            continue
        d = MODULE_DICT(m)
        raw = d.get('__file__')
        if raw is None and name == '__main__':
            raw = script(d)
        had = modules.get(id(m))
        if had is None or had[0] is not raw:  # the first look can come before Python gives __main__ its file
            if type(raw) is not str:
                file = '' if name == '__main__' else None
            else:
                file = os.path.abspath(raw)
                if file.startswith((HERE, STD, '<')) or 'site-packages' in file or 'dist-packages' in file or file.endswith('/sdk/python/perfly.py'):
                    file = None
            had = modules[id(m)] = raw, file
        file = had[1]
        if file is not None:
            if d.get('__name__') == '__mp_main__':  # also the name of the module of its classes
                d, name = spawned(d), '__mp_main__'
            yield d, file, name


# ---------------------------------------------------------------- lengths over time

series = {}  # (id of the module's variables or of the class, name) -> [(t, length)], only where it changed
looked = [0.0, 0]  # not before this time, and when it last looked
SIZED = (dict, list, set, deque)


def owners():
    """What holds the variables: (id, dict) of each module of the program, and of each class that is in it or in such a class."""
    todo, seen = [(d, d, module) for d, _, module in own_modules()], set()
    while todo:
        of, d, module = todo.pop()
        if id(of) in seen:
            continue
        seen.add(id(of))
        yield id(of), d
        for v in list(d.values()):
            if issubclass(type(v), type) and CLASS_DICT(v).get('__module__') == module:
                todo.append((v, CLASS_DICT(v), module))


def look(t):
    """Reads how long each list, dict, set and deque of a module or class is, about each 50 ms. `t`: now, in the recorder's microseconds."""
    a = clock()
    if a < looked[0] or not looking.acquire(False):
        return
    try:
        _look(t, a)
    finally:
        looking.release()


def _look(t, a):
    now = {}
    for of, d in owners():
        for name, v in list(d.items()):
            kind = type(v)
            if type(name) is not str or name.startswith('__') or not issubclass(kind, SIZED):
                continue
            n, s = length(v), series.setdefault((of, name), [])
            if not s or s[-1][1] != n:
                s.append((t, n))
                if len(s) > POINTS:
                    del s[1:-1:2]
            now[of, name] = d, next(base for base in SIZED if issubclass(kind, base))
    watch(now)
    b = clock()
    looked[0], looked[1] = a + min(.5, max(.05, (b - a) * 50)), t  # where a look takes long, they come less often


def forget():
    global held, looking
    series.clear()
    modules.clear()
    looked[0], looked[1] = 0.0, 0
    held, looking = _thread.RLock(), _thread.allocate_lock()  # another thread can have them at a fork
    active.clear()
    slots.clear()
    groups.clear()
    on[0] = crediting[0] = strange[0] = narrow[0] = False
    edges[:] = 0, 0.0, 0.0, 0


# ---------------------------------------------------------------- which run made it longer
#
# The recorder says when a step of the program starts and stops to run on a thread: `enter`. At each of these edges the lengths are read
# again. What changed since the edge before was done by the only thread that was active, or it is not known who did it. A thread that is
# active and not in a run, such as one of a library, has the step BETWEEN.

BETWEEN, BOTH, UNREAD = -1, -2, -3  # in place of a step: no run, two threads or more, and not read to keep the cost low
MOST_WATCHED = 32
BUDGET = .01  # of the processor time of the program
START = float(os.environ.get('PERFLY_COUNT_MS') or 10) / 1000  # seconds that are free, one time
held = _thread.RLock()  # one edge at a time. A signal handler can enter again on the same thread
looking = _thread.allocate_lock()
active = {}  # thread -> the step that it runs
slots = {}  # as in `series` -> Slot
holders = {}  # as in `series` -> (the dict that has it, its type), from the last look
groups = []  # [length of the type, what gives the values, the dict, their names, their Slots, their lengths], one for each dict and type
on, crediting, strange, narrow = [False], [False], [False], [False]  # strange: a thread was seen that the recorder does not know. narrow: watch only what grew
failed = [None]  # why the lengths are not read any more
edges = [0, 0.0, 0.0, 0]  # since the last look, seconds of one, seconds of all so far, how many are free until the next look

LENGTH = dict(LENGTHS)
ATOMS = frozenset(id(t) for t in (str, bytes, int, float, complex, bool, type(None)))  # by id: the hash of a class can be code of the program
PARTS = {id(t): t for t in (dict, list, set, deque, tuple, frozenset)}
NEAR = 16  # parts of one list that are looked at when it comes in
MANY = 20_000  # entries of one variable that are looked into


class Slot:
    """One variable. `order`, `values` and `inner` are sums over its entries. They say at the end whether all are still the same. None: not known."""
    __slots__ = ('id', 'base', 'before', 'n', 'steps', 'grew', 'order', 'values', 'inner', 'last')

    def __init__(self, o, base, grew=False):
        self.id, self.base, self.steps, self.grew, self.n = id(o), base, {}, grew, 0
        self.last, self.order, self.values, self.inner = 0, 0, 0, 0
        if LENGTH[base](o) > 1000:
            self.order = None
        self.became(o)
        self.before = self.n

    def became(self, o):
        """Takes the length that it has now, and returns the change."""
        size, had = LENGTH[self.base], self.n
        keys = values = ()
        for _ in range(3):  # another thread can change it between two of these lines
            self.n = n = size(o)
            d = n - had
            if d < 0 or self.base is set:
                self.order = None  # a set does not say which entries are new
            if self.order is None or not d:
                return d
            try:
                keys, values = newest(o, self.base, d)
            except (RuntimeError, StopIteration):
                continue
            if len(keys) == len(values) == d and size(o) == n:
                break
        else:
            self.order = None
            return d
        # Entries that did not come to the end make the sums wrong. Then the end says "not known".
        self.last = id(keys[0])
        if d == 1:
            self.order += n * self.last
            self.values += n * id(values[0])
        else:
            places = range(n, n - d, -1)
            self.order += sum(map(operator.mul, places, map(id, keys)))
            self.values += sum(map(operator.mul, places, map(id, values)))
        if self.inner is not None:
            inner = within(values, False) if d <= 2000 and n <= MANY else None
            self.inner = None if inner is None else self.inner + inner
        return d

    def same(self, o):
        """Whether each entry is one that was seen to come in, and whether nothing in the entries changed after that."""
        if id(o) != self.id or self.order is None or self.base is set:
            return False, False
        try:
            keys, values = newest(o, self.base, self.n + 1)
            places = range(len(keys), 0, -1)
            same = len(keys) == self.n and sum(map(operator.mul, places, map(id, keys))) == self.order
            return same, same and self.inner is not None and sum(map(operator.mul, places, map(id, values))) == self.values and within(values, True) == self.inner
        except RuntimeError:
            return False, False


def newest(o, base, n):
    """The last `n` entries, the newest first: keys, and values."""
    if n == 1:
        if base is not dict:
            x = (next(base.__reversed__(o)),)
            return x, x
        return (next(dict.__reversed__(o)),), (next(reversed(dict.values(o))),)
    if base is not dict:
        x = list(itertools.islice(base.__reversed__(o), n))
        return x, x
    return list(itertools.islice(dict.__reversed__(o), n)), list(itertools.islice(reversed(dict.values(o)), n))


def within(values, whole):
    """A sum over each list, dict and so on inside some entries: which one it is, its length and its first parts. None: there is something
    else in them, such as an object of a class, or too much. `whole`: also see that there is only plain data after the first parts."""
    todo, left, sum_ = list(values), 2_000_000 if whole else len(values) * 20 + 200, 0
    while todo:
        o = todo.pop()
        i = id(type(o))
        if i in ATOMS:
            continue
        base = PARTS.get(i)
        left -= 1
        if base is None or not left:
            return None
        n, parts = len(o), dict.values(o) if base is dict else o
        first = tuple(parts) if n <= NEAR else tuple(itertools.islice(parts, NEAR))
        sum_ += id(o) * (n + 1) + hash(tuple(map(id, first)))
        if not ATOMS.issuperset(map(id, map(type, first))):
            todo += first
        if whole and n > NEAR and not ATOMS.issuperset(map(id, map(type, parts))):
            return None
    return sum_


def enter(thread, step):
    """This thread runs a step from now on. None: it runs no code of the program."""
    if on[0]:
        with held:
            edges[0] += 1
            try:
                catch_up()
            except Exception as e:  # such as no memory or a full stack. The program must not see it
                on[0], strange[0], failed[0] = False, True, type(e).__name__
            if edges[0] > edges[3]:
                on[0] = False
            if step is None:
                active.pop(thread, None)
            else:
                active[thread] = step
    elif step is None:
        active.pop(thread, None)
    else:
        active[thread] = step


def catch_up():
    for g in groups:
        try:
            # The length of the built-in type: for another object it raises, and runs no code of it.
            if tuple(map(g[0], g[1](g[2]))) == g[5]:
                continue
        except (KeyError, TypeError):
            pass
        credit(g)


def credit(g):
    if crediting[0]:
        return  # a signal handler came in the middle of this
    crediting[0] = True
    a = clock()
    try:
        size, _, d, names, its, had = g
        who = list(active.values())
        who = BOTH if strange[0] or len(who) > 1 else who[0] if who else BETWEEN
        now = list(had)
        for i, slot in enumerate(its):
            o = d.get(names[i])
            if not issubclass(type(o), slot.base):
                slot.id = 0
                continue
            n = size(o)
            if n == had[i]:
                continue
            if id(o) != slot.id:
                slot.__init__(o, slot.base, True)  # the entries of the one before are not in the variable
            else:
                count(slot, o, who)
            now[i] = slot.n
        now[len(its):] = now[:len(now) - len(its)]
        g[5] = tuple(now)
    finally:
        crediting[0] = False
        edges[2] += clock() - a


def count(slot, o, who):
    d = slot.became(o)
    if d:
        slot.steps.setdefault(who, [0, 0])[d < 0] += abs(d)
        slot.grew = True


def watch(now):
    """After each look: what is new, what got another container, and whether the cost lets us go on. `now`: key -> (dict, type)."""
    cpu = time.process_time()
    global holders
    with held:
        holders = now
        was = on[0]
        if was:
            catch_up()
        watched = {id(s) for g in groups for s in g[4]} if was else ()
        for key in slots.keys() - now.keys():
            del slots[key]
        for key, (d, base) in now.items():
            o, slot = d.get(key[1]), slots.get(key)
            if not issubclass(type(o), base):
                continue
            if slot is None or slot.id != id(o) or slot.base is not base:
                if slot is None:
                    slots[key] = Slot(o, base)
                else:
                    slot.__init__(o, base, True)
                continue
            n = LENGTH[base](o)
            if n != slot.n:
                if id(slot) not in watched:
                    count(slot, o, UNREAD)
            elif slot.order is not None and slot.last:
                last = newest(o, base, 2)[0] if n else ()
                if last and id(last[0]) != slot.last and LENGTH[base](o) == n:
                    slot.order = None  # one came and one went inside one run
        edges[2] += edges[0] * edges[1]
        edges[0] = 0
        free = START + BUDGET * cpu - edges[2]
        on[0] = failed[0] is None and free > 0
        if not on[0] or len(slots) > MOST_WATCHED:
            narrow[0] = True
        if on[0]:
            pick = [(key, s) for key, s in slots.items() if s.grew or not narrow[0]]
            pick = sorted(pick, key=lambda x: -x[1].n)[:MOST_WATCHED]
            by = {}
            for key, s in pick:
                d = now[key][0]
                by.setdefault((key[0], s.base), (d, []))[1].append((key[1], s))
            groups[:] = [[LENGTH[base], operator.itemgetter(*(names := [n for n, _ in its]), *names[:len(names) == 1]), d, names, [s for _, s in its], None]
                         for (_, base), (d, its) in by.items()]
            for g in groups:
                had = tuple(s.n for s in g[4])
                g[5] = had + had[:len(had) == 1]
            edges[1] = cost()
            edges[3] = free / edges[1]


def cost():
    """The seconds that one edge takes, about."""
    best = 1.0
    for _ in range(3):
        a = clock()
        for g in groups:
            tuple(map(g[0], g[1](g[2]))) == g[5]
        best = min(best, clock() - a)
    return best + 1.2e-7


def stop(at):
    """The last edge. `at`: step -> its place in the recording. From now on a Slot has places."""
    with held:
        if on[0]:
            catch_up()
        on[0] = False
        for key, s in slots.items():
            o = holders[key][0].get(key[1])
            if id(o) == s.id:
                count(s, o, UNREAD)  # nothing, unless it was not read since the last look
            steps = {}
            for step, (added, removed) in s.steps.items():
                x = steps.setdefault(at.get(step, BETWEEN) if step >= 0 else step, [0, 0])
                x[0] += added
                x[1] += removed
            s.steps = steps


# ---------------------------------------------------------------- the code

def binds(node):
    """The names that this node binds in its scope."""
    t = type(node)
    if t is _ast.Name:
        return (node.id,) if type(node.ctx) is _ast.Store else ()
    if t in DEFS or t in (_ast.ExceptHandler, _ast.MatchAs, _ast.MatchStar):
        return (node.name,) if node.name else ()
    if t in (_ast.Import, _ast.ImportFrom):
        return [a.asname or a.name.split('.')[0] for a in node.names]
    if t is _ast.MatchMapping:
        return (node.rest,) if node.rest else ()
    return ()


DEFS = (_ast.FunctionDef, _ast.AsyncFunctionDef, _ast.ClassDef)


def parts(node):
    for field in node._fields:
        child = getattr(node, field, None)
        for c in child if type(child) is list else (child,):
            if isinstance(c, _ast.AST):
                yield c


def read(file):
    """What the source of a file says about its names, or None. It parses the file and runs nothing."""
    import warnings
    try:
        with open(file, 'rb') as f:
            text = f.read()
        with warnings.catch_warnings():
            warnings.simplefilter('ignore')  # such as an invalid escape: the program has said it already
            tree = compile(text, file, 'exec', _ast.PyCF_ONLY_AST, dont_inherit=True)
    except (OSError, SyntaxError, ValueError, RecursionError):
        return None
    # `classes`: the names in the body of each class, and their lines. `sets`: the line of `Name.attribute = …`.
    code = types.SimpleNamespace(words=set(), imported=set(), bound={}, adds={}, attrs=set(), classes={}, sets={})
    words, bound, adds = code.words, code.bound, code.adds
    todo = [(tree, frozenset(), frozenset(), '')]  # a node, the names that are local there and in a function there, and where it is
    while todo:
        node, local, outer, place = todo.pop()
        t = type(node)
        for name in binds(node):
            words.add(name)
            if name in local:
                continue
            if t in (_ast.Import, _ast.ImportFrom):
                code.imported.add(name)
            else:
                bound[name] = min(node.lineno, bound.get(name, node.lineno))
        if t is _ast.ClassDef:
            place += node.name
            names = local_names(node)
            code.classes[place] = {**code.classes.get(place, {}), **names}  # it can be there two times, such as in a try and its except
            local = outer | names.keys()  # a method does not see them
            place += '.'
        elif t in DEFS or t is _ast.Lambda:
            local = outer = outer | local_names(node).keys()
            place += f"{getattr(node, 'name', '<lambda>')}.<locals>."
        elif t is _ast.Name:
            words.add(node.id)
        elif t is _ast.Attribute:
            code.attrs.add(node.attr)
            if type(node.ctx) is _ast.Store and type(node.value) is _ast.Name:
                code.sets.setdefault((node.value.id, node.attr), node.lineno)
        elif t is _ast.Subscript:
            if type(node.ctx) is _ast.Store and type(node.value) is _ast.Name and node.value.id not in local:
                adds.setdefault(node.value.id, set()).add(node.lineno)
        elif t is _ast.Call:
            f = node.func
            if type(f) is _ast.Attribute and f.attr in ADDERS and type(f.value) is _ast.Name and f.value.id not in local:
                adds.setdefault(f.value.id, set()).add(node.lineno)
        todo.extend((c, local, outer, place) for c in parts(node))
    return code


def local_names(fn):
    """The parameters of a function or class body and the names that it binds, without what it declares global. Each with its first line."""
    out, outer = {}, set()
    args = getattr(fn, 'args', None)
    if args is not None:
        out.update((a.arg, a.lineno) for a in (*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg) if a is not None)
    todo = list(fn.body) if type(fn.body) is list else [fn.body]
    while todo:
        node = todo.pop()
        t = type(node)
        if t is _ast.Global:
            outer.update(node.names)
        for name in binds(node):
            out[name] = min(node.lineno, out.get(name, node.lineno))
        if t not in DEFS and t is not _ast.Lambda:
            todo.extend(parts(node))
    return {name: line for name, line in out.items() if name not in outer}


# ---------------------------------------------------------------- the walk

def own_classes(files):
    """(The class, its attributes, its name, its file) for the classes of the program's own files, also those in a function or in another class. `files`: the name of a module -> its file."""
    todo, seen = [object], set()
    while todo:
        c = todo.pop()
        if id(c) in seen:
            continue
        seen.add(id(c))
        todo.extend(SUBCLASSES(c))
        d, name = CLASS_DICT(c), QUALNAME(c)
        module = d.get('__module__')
        if type(module) is str and module in files and type(name) is str:
            yield c, d, name, files[module]


def variables(over):
    """The module variables and class attributes that hold data, one per name and file. Also: every name in the code of these files, and
    whether time was up before all files were read."""
    found, words, same, read_, files, dicts, cut = {}, set(), {}, {}, {}, set(), False

    def put(file, shown, line, v, adds, of):
        # `from a import *` brings a name a second time. The one with a line stays.
        had = same.get((id(v), shown)) if of else None
        if had is not None:
            if had[1] or not line:
                return
            del found[had[0]]
        g = found.get((file, shown))
        if g is None:
            g = found[file, shown] = {'name': shown, 'file': file, 'line': line, 'values': [], 'of': [], 'adds': sorted(adds)}
        g['values'].append(v)
        g['of'].append(of)
        if of:
            same[id(v), shown] = (file, shown), line

    for d, file, module in own_modules():
        if id(d) in dicts:
            continue  # one module with two names
        dicts.add(id(d))
        if found and over():
            cut = True
            break
        if file not in read_:
            read_[file] = read(file) if file and not file.endswith(('.so', '.pyd', '.pyc')) else None
        code = read_[file]
        if code:
            words |= code.words
            files[module] = file
        for name, v in list(d.items()):
            named = type(name) is str
            if named and name.startswith('__') and name.endswith('__'):
                continue
            if named and code and name in code.imported and name not in code.bound:
                continue  # it counts where it is made, and not at all when a library made it
            if v is None or type(v) is bool or not fact(type(v))[1]:
                continue
            if named and code and name in code.words:
                put(file, name, code.bound.get(name, 0), v, code.adds.get(name, ()), (id(d), name))
            else:
                put(file, DYNAMIC, 0, v, (), 0)

    attrs = set().union(*(code.attrs for code in read_.values() if code))
    for c, d, place, file in own_classes(files):
        code, own = read_[file], place.rpartition('.')[2]
        lines = code.classes.get(place)
        if lines is None:
            continue  # made while the program ran: its name can be data
        private = f"_{own.lstrip('_')}"  # Python puts it before a name such as __cache
        for name, v in list(d.items()):
            if type(name) is not str or name.startswith('__') and name.endswith('__') or issubclass(type(v), PLAIN):
                continue
            key = id(c), name
            for wrapper, inner in WRAPPERS:
                if issubclass(type(v), wrapper):
                    v = inner(v)  # what is in it can be a function with a cache
            if v is None or type(v) is bool or not fact(type(v))[1]:
                continue
            if name.startswith(private + '__'):
                name = name[len(private):]
            if name in lines or name in attrs:
                put(file, f'{place}.{name}', lines.get(name) or code.sets.get((own, name), 0), v, (), key)
            else:
                put(file, f'vars({place})[…]', 0, v, (), 0)
    return list(found.values()), words, cut


def reach(values, shut, over):
    """All data that some values reach: id -> size * 8 + kind. Also: the bytes that each value added, and whether time was up."""
    mine, added = {}, []
    known, type_of, id_of, more = facts.get, type, id, referents  # this loop runs once for each object
    for root in values:
        todo, sum_ = [root], 0
        pop, push = todo.pop, todo.extend
        while todo:
            for _ in range(min(4096, len(todo))):
                o = pop()
                i = id_of(o)
                if i in mine or i in shut:
                    continue
                t = type_of(o)
                _, data, kind, size, also = known(id_of(t)) or fact(t)
                if not data:
                    continue
                b = size(o)
                mine[i] = b * 8 + kind
                sum_ += b
                push(more(o))
                if also:
                    push(also(o))
            if over():
                added.append(sum_)
                return mine, added, True
        added.append(sum_)
    return mine, added, False


def kept(limit, t, stopped=False):
    """What the variables hold, or None when the program has none. `limit`: seconds of processor time of this thread. `t`: the time of the last look."""
    from collections import Counter
    began = clock()
    cpu, wall = time.thread_time() + limit, began + WALL_S
    over = lambda: time.thread_time() > cpu or clock() > wall
    groups, words, cut = variables(lambda: time.thread_time() > cpu - limit / 2 or clock() > wall)  # the walk has the other half at least
    # The variables of a module, held as data, are not one variable's.
    shut = {id(MODULE_DICT(m)) for m in list(sys.modules.values()) if issubclass(type(m), types.ModuleType)} | {id(d) for d, _, _ in own_modules()}
    up = False
    for k, g in enumerate(groups):
        up = up or k > 0 and over()
        if up:
            g['mine'], g['added'] = {}, []
        else:
            g['mine'], g['added'], up = reach(g['values'], shut, over)
        g['reach'] = sum(g['added'])
    groups.sort(key=lambda g: (-g['reach'], not g['line']))
    cut, owner = cut or up, {}
    for k, g in enumerate(groups):
        # Each step here must cost what this variable reaches, and not what all of them reach.
        g['own'] = {i for i in g['mine'] if i not in owner} if owner else g['mine'].keys()
        owner.update(dict.fromkeys(g['own'], k))
        g['counts'] = Counter(map(g['mine'].__getitem__, g['own']))  # equal size and kind become one, which is much less to add up
        g['bytes'] = sum((x >> 3) * n for x, n in g['counts'].items())
    listed = sorted((k for k, g in enumerate(groups) if g['bytes']), key=lambda k: -groups[k]['bytes'])
    if not listed:
        return None
    total = sum(groups[k]['bytes'] for k in listed)
    top = [k for k in listed if groups[k]['bytes'] * 1000 >= total][:MOST]
    also = {k: {} for k in top}  # who else reaches the data that counts for one
    for j, g in enumerate(groups):
        for i in g['mine'] if len(g['own']) < len(g['mine']) else ():
            k = owner[i]
            if k != j and k in also:
                also[k][j] = also[k].get(j, 0) + (g['mine'][i] >> 3)

    def what(v):
        t_ = type(v)
        name = CLASS_NAME(t_)
        if type(name) is not str:
            return 'object'
        return name if CLASS_DICT(t_).get('__module__', 'builtins') in ('builtins', 'collections') or name in words else 'object'

    def one(k):
        g = groups[k]
        inside = {}
        for x, count in g['counts'].items():
            n = inside.setdefault(x & 7, [0, 0])
            n[0] += count
            n[1] += (x >> 3) * count
        big = max(range(len(g['added'])), key=g['added'].__getitem__)
        value = g['values'][big]
        largest = {'what': what(value), 'bytes': g['added'][big]}
        n = length(value)
        if n is not None:
            largest.update(entries=n, sure='exact')
        out = {
            'name': g['name'], 'file': g['file'], 'line': g['line'], 'times': len(g['values']), 'bytes': g['bytes'],
            'frees': -1,  # not known: nothing here says who else refers to an object
            'largest': largest,
            'inside': sorted(({'kind': KINDS[c], 'n': n_, 'bytes': b} for c, (n_, b) in inside.items()), key=lambda x: -x['bytes']),
            'copies': 0, 'alike': 0, 'adds': g['adds'],
            'also': [{'name': groups[j]['name'], 'file': groups[j]['file'], 'line': groups[j]['line'], 'bytes': b}
                     for j, b in sorted(also[k].items(), key=lambda x: -x[1])[:5] if b * 50 >= g['bytes']],
        }
        s = series.get(g['of'][big])  # of the same one: a file that is loaded two times has two
        if s:
            last = s[-1][1]
            out['lengths'] = s + [(looked[1], last)] if looked[1] > s[-1][0] else s[:]
            if n is not None and n != last:
                out['lengths'].append((t, n))
        slot = slots.get(g['of'][big])
        if slot and slot.id == id(value) and not over():
            same, whole = slot.same(value)
            out['counts'] = {'before': slot.before, 'steps': [[i, *x] for i, x in slot.steps.items()], 'same': same, 'whole': whole}
        return out

    out = [one(k) for k in top]
    rest = listed[:]
    for k in top:
        rest.remove(k)
    return {
        'pid': os.getpid(), 'total': total, 'outside': 0, 'variables': out,
        'smaller': {'n': len(rest), 'bytes': sum(groups[k]['bytes'] for k in rest)},
        'rest': {'unnamed': 0, 'code': 0, 'node': 0, 'recorder': 0},
        'walk': {'took': round((clock() - began) * 1e6), 'cut': cut, 'stopped': stopped},
    }


def announce(out):
    """Tells perfly to wait for this process: the program that perfly started can end before it."""
    try:
        os.makedirs(out, exist_ok=True)
        path = os.path.join(out, f'busy-{os.getpid()}')
        with open(path + '.tmp', 'w') as f:
            f.write(str(os.getpid()))
        os.replace(path + '.tmp', path)  # it never shows without the pid
    except OSError:
        pass


def write(out, t, stopped):
    """Writes heap-<pid>.json beside the recording. It never raises: the program must end as it would."""
    enabled = gc.isenabled()
    gc.disable()  # a collection would run finalizers of the program in the middle of the walk
    # perfly sends SIGUSR2 to a program that still runs 5 s after it was told to stop. That must not end the walk.
    held = False
    try:
        if signal.getsignal(signal.SIGUSR2) == signal.SIG_DFL:
            signal.signal(signal.SIGUSR2, signal.SIG_IGN)
            held = True
    except (AttributeError, ValueError, OSError):
        pass  # no such signal here, or not the main thread
    try:
        try:
            found = kept(float(os.environ.get('PERFLY_WALK_MS') or 2000) / 1000, t, stopped)
            result = {'kept': found} if found else {'nothing': True}
        except BaseException as e:
            result = {'failed': type(e).__name__}  # the message of an error can have data in it
        import json
        path = os.path.join(out, f'heap-{os.getpid()}.json')
        with open(path + '.tmp', 'w') as f:
            json.dump(result, f, separators=(',', ':'))
        os.replace(path + '.tmp', path)
    except BaseException as e:
        sys.stderr.write(f'perfly: the variables of process {os.getpid()} are not in the recording: {type(e).__name__}\n')
    finally:
        if enabled:
            gc.enable()
        if held:
            signal.signal(signal.SIGUSR2, signal.SIG_DFL)
