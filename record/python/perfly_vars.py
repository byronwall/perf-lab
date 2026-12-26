"""What the module variables of the program hold at the end, and how long its lists and dicts are while it runs.

No code of the program runs here: no __getattr__, __repr__, __eq__, __hash__, __len__, __sizeof__ or property of its classes. A size is
what `sys.getsizeof` says. No text and no key of the data leaves this file: only names that are in the code, counts, sizes and places.

An object counts once, for the variable that reaches the most. The result has the shape of `Kept` in src/recording.ts.
"""
import _ast
import _collections
import gc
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
CLASS_NAME = type.__dict__['__name__'].__get__
C_METHOD = type(object.__sizeof__)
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

# id of a type -> (the type, is data, its kind, how to size one). By id: the hash of a class can be code of the program.
facts = {}


def fact(t):
    f = facts.get(id(t))
    if f is None:
        data = not issubclass(t, NOT_DATA) and CLASS_DICT(t).get('__module__') != 'perfly_record'
        kind = next((k for base, k in KIND_OF if issubclass(t, base)), 1)
        f = facts[id(t)] = (t, data, kind, sizer(t))
    return f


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


def own_modules():
    """The modules of the program's own files: their variables and their file."""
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
            yield d, file


# ---------------------------------------------------------------- lengths over time

series = {}  # (file, name) -> [(t, length)], only where it changed
looked = [0.0, 0]  # not before this time, and when it last looked
SIZED = (dict, list, set, deque)


def look(t):
    """Reads how long each list, dict, set and deque of a module is, about each 50 ms. `t`: now, in the recorder's microseconds."""
    a = clock()
    if a < looked[0]:
        return
    for d, file in own_modules():
        for name, v in list(d.items()):
            kind = type(v)
            if type(name) is not str or name.startswith('__') or not issubclass(kind, SIZED):
                continue
            n, s = length(v), series.setdefault((file, name), [])
            if not s or s[-1][1] != n:
                s.append((t, n))
                if len(s) > POINTS:
                    del s[1:-1:2]
    b = clock()
    looked[0], looked[1] = a + min(.5, max(.05, (b - a) * 50)), t  # where a look takes long, they come less often


def forget():
    series.clear()
    modules.clear()
    looked[0], looked[1] = 0.0, 0


# ---------------------------------------------------------------- the code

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
    words, imported, bound, adds = set(), set(), {}, {}
    todo = [(tree, frozenset())]  # a node, and the names that are local there
    while todo:
        node, local = todo.pop()
        t = type(node)
        if t in (_ast.FunctionDef, _ast.AsyncFunctionDef, _ast.Lambda, _ast.ClassDef):
            local = local | local_names(node)
        elif t is _ast.Name:
            words.add(node.id)
            if type(node.ctx) is _ast.Store and node.id not in local:
                bound[node.id] = min(node.lineno, bound.get(node.id, node.lineno))
        elif t in (_ast.Import, _ast.ImportFrom):
            for a in node.names:
                name = a.asname or a.name.split('.')[0]
                words.add(name)
                if not local:
                    imported.add(name)
        elif t is _ast.Subscript:
            if type(node.ctx) is _ast.Store and type(node.value) is _ast.Name and node.value.id not in local:
                adds.setdefault(node.value.id, set()).add(node.lineno)
        elif t is _ast.Call:
            f = node.func
            if type(f) is _ast.Attribute and f.attr in ADDERS and type(f.value) is _ast.Name and f.value.id not in local:
                adds.setdefault(f.value.id, set()).add(node.lineno)
        for field in node._fields:
            child = getattr(node, field, None)
            for c in child if type(child) is list else (child,):
                if isinstance(c, _ast.AST):
                    todo.append((c, local))
    return words, imported, bound, adds


def local_names(fn):
    """The parameters of a function or class body and the names that it binds, without what it declares global."""
    out, outer, todo = set(), set(), []
    args = getattr(fn, 'args', None)
    if args is not None:
        out.update(a.arg for a in (*args.posonlyargs, *args.args, *args.kwonlyargs, args.vararg, args.kwarg) if a is not None)
    body = fn.body
    todo.extend(body if type(body) is list else [body])
    while todo:
        node = todo.pop()
        t = type(node)
        if t is _ast.Global:
            outer.update(node.names)
        elif t is _ast.Name and type(node.ctx) is _ast.Store:
            out.add(node.id)
        elif t in (_ast.FunctionDef, _ast.AsyncFunctionDef, _ast.ClassDef, _ast.Lambda):
            continue
        for field in node._fields:
            child = getattr(node, field, None)
            todo.extend(c for c in (child if type(child) is list else (child,)) if isinstance(c, _ast.AST))
    return out - outer


# ---------------------------------------------------------------- the walk

def variables():
    """The module variables that hold data, one per name and file. Also: every name in the code of these files."""
    found, words, same = {}, set(), {}
    for d, file in own_modules():
        code = read(file) if file and not file.endswith(('.so', '.pyd', '.pyc')) else None
        in_code, imported, bound, adds = code or ((), (), {}, {})
        words.update(in_code)
        for name, v in list(d.items()):
            named = type(name) is str
            if named and name.startswith('__') and name.endswith('__'):
                continue
            if named and name in imported and name not in bound:
                continue  # it counts where it is made, and not at all when a library made it
            if v is None or type(v) is bool or not fact(type(v))[1]:
                continue
            shown = name if named and name in in_code else DYNAMIC
            line = bound.get(shown, 0)
            # `from a import *` brings a name a second time. The one with a line stays.
            had = same.get((id(v), name)) if shown is not DYNAMIC else None
            if had is not None:
                if had[1] or not line:
                    continue
                del found[had[0]]
            g = found.get((file, shown))
            if g is None:
                g = found[file, shown] = {'name': shown, 'file': file, 'line': line, 'values': [],
                                          'adds': sorted(adds.get(shown, ()))}
            g['values'].append(v)
            if shown is not DYNAMIC:
                same[id(v), name] = ((file, shown), line)
    return list(found.values()), words


def reach(values, shut, over):
    """All data that some values reach: id -> size * 8 + kind. Also: the bytes that each value added, and whether time was up."""
    mine, added, seen = {}, [], 0
    known, type_of, id_of, more = facts.get, type, id, referents  # this loop runs once for each object
    for root in values:
        todo, sum_ = [root], 0
        pop, push = todo.pop, todo.extend
        while todo:
            o = pop()
            i = id_of(o)
            if i in mine or i in shut:
                continue
            t = type_of(o)
            _, data, kind, size = known(id_of(t)) or fact(t)
            if not data:
                continue
            b = size(o)
            mine[i] = b * 8 + kind
            sum_ += b
            push(more(o))
            if issubclass(t, dict):
                push(dict.keys(o))  # a dict whose keys are all texts does not name them to the collector
            seen += 1
            if not seen & 1023 and over():
                added.append(sum_)
                return mine, added, True
        added.append(sum_)
    return mine, added, False


def kept(limit, t):
    """What the variables hold, or None when the program has none. `limit`: seconds of processor time of this thread. `t`: the time of the last look."""
    from collections import Counter
    began = clock()
    groups, words = variables()
    # The variables of a module, held as data, are not one variable's.
    shut = {id(MODULE_DICT(m)) for m in list(sys.modules.values()) if issubclass(type(m), types.ModuleType)}
    cut = False
    cpu, wall = time.thread_time() + limit, clock() + WALL_S
    over = lambda: time.thread_time() > cpu or clock() > wall
    for k, g in enumerate(groups):
        cut = cut or k > 0 and over()
        if cut:
            g['mine'], g['added'] = {}, []
        else:
            g['mine'], g['added'], cut = reach(g['values'], shut, over)
        g['reach'] = sum(g['added'])
    groups.sort(key=lambda g: (-g['reach'], not g['line']))
    owner = {}
    for k, g in enumerate(groups):
        g['own'] = g['mine'].keys() - owner.keys()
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
        for i in g['mine'].keys() - g['own']:
            k = owner[i]
            if k in also:
                also[k][j] = also[k].get(j, 0) + (g['mine'][i] >> 3)

    def what(v):
        t_ = type(v)
        name = CLASS_NAME(t_)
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
        s = series.get((g['file'], g['name']))
        if s:
            last = s[-1][1]
            out['lengths'] = s + [(looked[1], last)] if looked[1] > s[-1][0] else s[:]
            if n is not None and n != last:
                out['lengths'].append((t, n))
        return out

    out = [one(k) for k in top]
    rest = listed[:]
    for k in top:
        rest.remove(k)
    return {
        'pid': os.getpid(), 'total': total, 'outside': 0, 'variables': out,
        'smaller': {'n': len(rest), 'bytes': sum(groups[k]['bytes'] for k in rest)},
        'rest': {'unnamed': 0, 'code': 0, 'node': 0, 'recorder': 0},
        'walk': {'took': round((clock() - began) * 1e6), 'cut': cut},
    }


def announce(out):
    """Tells perfly to wait for this process: the program that perfly started can end before it."""
    try:
        os.makedirs(out, exist_ok=True)
        with open(os.path.join(out, f'busy-{os.getpid()}'), 'w') as f:
            f.write(str(os.getpid()))
    except OSError:
        pass


def write(out, t):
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
            found = kept(float(os.environ.get('PERFLY_WALK_MS') or 2000) / 1000, t)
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
