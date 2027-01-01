"""The disk that a Python program takes: which files it made, changed and deleted, and the bytes that only they hold.

Python tells an audit hook of each open, delete, move and copy before it does it, also when C code or a `from` import makes the call. So no
function of the program is replaced. The size is read later: when the sampler comes by, when the file is deleted or moved, and at the end.

The size of a file is not what it takes. On APFS a clone has the full size and the full blocks, and shares them. So the size here is what the
file system calls private: what the disk gets back when this file goes. A file is known by its inode and not by its path. APFS counts
inodes up and uses none again, so one above that of a file that perfly made at the start is new since then.

It writes $PERFLY_OUT/disk-<pid>.json, a `DiskFile` of src/recording.ts."""
import os
import stat
import sys
import threading
from heapq import heappop, heappush
from time import thread_time_ns

O_WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC
FIRST, GROW = 10_000, 50_000  # us: how soon a written file is looked at, and again when it grew
PER_LOOK = 200                # files that the sampler looks at in one turn: it holds the GIL
MOST = int(os.environ.get('PERFLY_MOST_FILES') or 200_000)
WALK_US, WALKS_US = 500_000, 2_000_000  # the time for what one child left, and for all of them
MAC = sys.platform == 'darwin'
LAG = 1000 if MAC else 10_000  # us: Linux takes the time of a file from its last clock tick, so a file can look older than it is
EMPTY = 1_000_000  # us: how long an open file with nothing in it is expected to get something

HERE = (lambda: 0).__code__.co_filename
on = [False]
ops = []
waits = {}      # path -> Written, for a file that can still grow
fresh = {}      # the same, for those that had grown at the last look, or had no look yet
turns = []      # a heap of (when to look, path)
mine = set()    # inodes that this process has told of
left_out = [0]
spent = [0, 0]  # us: in the hooks and the looks, and of that in walks
gaps = {}
own = threading.local()
began = [0, 0, 0]  # us, device and inode of the marker
R = None        # the recorder: its clock, its stacks and what runs now


class Written:
    """A file that was opened for writing."""
    __slots__ = ('t', 'due', 'bytes', 'was', 'new', 'source', 'who')

    def __init__(self, t, was, new, source, who):
        self.t, self.due, self.bytes, self.was, self.new, self.source, self.who = t, t + FIRST, -1, was, new, source, who


# ---------------------------------------------------------------- what a file holds

def private():
    """A function that gives the bytes that only this file holds, or None when it shares nothing. None at all where the system does not tell."""
    if not MAC:
        return None
    import ctypes as c
    lib = c.PyDLL(None)

    class List(c.Structure):
        _fields_ = [('count', c.c_ushort), ('reserved', c.c_ushort), *((k, c.c_uint) for k in ('common', 'volume', 'folder', 'file', 'fork'))]
    RETURNED, PRIVATE, FLAGS, SHARES, NOFOLLOW, EXTENDED = 0x80000000, 8, 0x200, 1, 1, 0x20
    flags, size, buf = List(5, 0, RETURNED, 0, 0, 0, FLAGS), List(5, 0, RETURNED, 0, 0, 0, PRIVATE), c.c_uint32 * 16
    how, ref, call = c.c_ulong(NOFOLLOW | EXTENDED), c.byref, lib.getattrlist

    def ask(path, what, bit):  # the answer: its length, five words that say what is in it, and the number
        answer = buf()
        if call(path, ref(what), answer, 64, how) or not answer[5] & bit:
            return None
        return answer[6] | answer[7] << 32

    def read(path):
        path = os.fsencode(path)
        have = ask(path, flags, FLAGS)
        return None if have is None or not have & SHARES else ask(path, size, PRIVATE)
    exact[0] = ask(os.fsencode(R.OUT), flags, FLAGS) is not None
    return read if exact[0] else None


exact = [False]
only = [None]
born = [None]


def birth():
    """Linux: a function that gives when a file was made, in us, or None. `os.stat` has only the last change, and a new mode or name is one too."""
    import ctypes as c
    call, buf = c.PyDLL(None).statx, (c.c_uint64 * 32)()
    call.argtypes = [c.c_int, c.c_char_p, c.c_int, c.c_uint, c.c_void_p]
    HERE, NOFOLLOW, BTIME = -100, 0x100, 0x800

    def read(path):
        if call(HERE, os.fsencode(path), NOFOLLOW, BTIME, buf) or not buf[0] & BTIME:
            return None
        return buf[10] * 1_000_000 + (buf[11] & 0xffffffff) // 1000
    return read


class Look:
    """A file as it is now. `bytes`: what only it holds. `of`: all its blocks, when it shares some."""
    __slots__ = ('ino', 'bytes', 'of', 'links', 'new', 'changed')

    def __init__(self, path, s):
        self.ino, self.links, self.changed = s.st_ino, s.st_nlink, s.st_ctime_ns // 1000
        self.bytes = self.of = s.st_blocks * 512
        if only[0] and self.bytes:
            b = only[0](path)
            if b is not None:
                self.bytes = min(b, self.of)
        if MAC and s.st_dev == began[1]:
            self.new = s.st_ino > began[2]
        else:
            made = s.st_birthtime * 1e6 if hasattr(s, 'st_birthtime') else born[0] and self.changed >= began[0] and born[0](path) or self.changed
            self.new = min(self.changed, made) >= began[0]


def look(path, dir_fd=None):
    """None for what is no file, and for what is not there."""
    try:
        s = os.lstat(path, dir_fd=dir_fd)
    except (OSError, ValueError):
        return None
    if not stat.S_ISREG(s.st_mode):
        return None
    return Look(path if dir_fd is None else full(path, dir_fd), s)


def tidy(p):
    """One name for each file: a Mac has two for some folders."""
    if '/.' in p or '//' in p or p.endswith('/'):
        p = os.path.normpath(p)
    return p[8:] if MAC and p.startswith(('/private/var/', '/private/tmp/')) else p


def full(path, dir_fd=-1):
    p = os.fsdecode(path)
    if p[:1] != '/':
        if dir_fd is not None and dir_fd >= 0:
            if MAC:
                import fcntl
                p = f"{os.fsdecode(fcntl.fcntl(dir_fd, 50, bytes(1024)).rstrip(bytes(1)))}/{p}"  # F_GETPATH
            else:
                p = f'{os.readlink(f"/proc/self/fd/{dir_fd}")}/{p}'
        else:
            p = f'{os.getcwd()}/{p}'
    return tidy(p)


# ---------------------------------------------------------------- the log

def add(op, t, path, x, who, **more):
    if len(ops) >= MOST:
        left_out[0] += 1
        return
    o = {'op': op, 't': t, 'path': path, 'who': who, **more}
    if x is not None:
        o['ino'], o['bytes'] = x.ino, x.bytes
        if x.of > x.bytes:
            o['of'] = x.of
        if not x.new:
            o['old'] = 1
        if x.ino not in mine:
            o['made'] = x.changed  # when it came, if nobody else tells of it
        if not exact[0] and ('from' in more or x.ino not in mine and op != 'put'):
            o['most'] = 1  # a copy can share its blocks, and this system does not tell
        if op == 'drop':
            mine.discard(x.ino)  # Linux gives the number to the next file
    ops.append(o)


def who():
    """The stack, the node and the root of the code that runs now."""
    f = sys._getframe(1)
    while f.f_back is not None and f.f_code.co_filename == HERE:
        f = f.f_back
    ts = getattr(R.tls, 'state', None)
    return R.stack(f), ts.node if ts else -1, R.here() if ts else R.CMD


def settle(path, w, t):
    """Reads what a written file holds now. None when it is not there."""
    x = look(path)
    first = w.bytes < 0
    if x is None:
        fresh.pop(path, None)
        return None
    if w.bytes < 0 and not w.new and x.bytes == w.was:
        w.bytes = x.bytes  # opened, and as large as before
    if x.bytes != w.bytes:
        more = {k: v for k, v in (('from', w.source), ('was', w.was)) if v}
        if w.new:
            more['full'] = 1
        add('put', min(t, max(w.t, x.changed)), path, x, w.who, **more)
        mine.add(x.ino)
        w.bytes, w.due = x.bytes, t + GROW
        if first:
            w.due = t + FIRST if not w.source else 0  # a copy is whole when it is there, so only the end looks again
        w.new = False
        if w.source:
            fresh.pop(path, None)
    else:
        if not first and (x.bytes or t - w.t > EMPTY):
            fresh.pop(path, None)
        w.due = t + max(FIRST, t - w.t)  # one that does not grow is asked for less and less
    return x


def poll(t):
    """The sampler calls it at each of its turns."""
    if not turns or turns[0][0] > t or not on[0]:
        return
    began = thread_time_ns()
    for _ in range(PER_LOOK):
        if not turns or turns[0][0] > t:
            break
        due, path = heappop(turns)
        w = waits.get(path)
        if w is None or w.due != due:
            continue
        if not settle(path, w, t):
            waits.pop(path, None)
        elif w.due:
            heappush(turns, (w.due, path))
    spent[0] += (thread_time_ns() - began) // 1000  # not by the clock: this thread also waits for the GIL, while the program goes on


def before_child(*_):
    """A child is about to start, and it can delete what was just written before the sampler comes by."""
    t = R.now()
    for path, w in list(fresh.items()):
        if waits.get(path) is not w:
            del fresh[path]
        elif settle(path, w, t):
            w.due = t + FIRST  # also for a copy: another thread can be in the middle of it
            heappush(turns, (w.due, path))


def ahead(path, t):
    """The file is about to go or to get another name."""
    w = waits.pop(path, None)
    return w, settle(path, w, t) if w else None


# ---------------------------------------------------------------- what Python tells

def skip(path):
    return path.startswith(OURS[0]) or path.startswith('/dev/')


OURS = ['']


def opened(path, mode, flags):
    if not flags & O_WRITES or isinstance(path, int):
        return
    write(full(path), flags & os.O_TRUNC)


def write(path, empties=0):
    if skip(path):
        return
    t = R.now()
    copies = getattr(own, 'copies', None)
    source = copies.pop(path, None) if copies else None
    had = waits.get(path)
    x = look(path)
    if had and had.bytes < 0 and not empties:
        return
    if had:
        settle(path, had, t)
    was = x.bytes if x and not x.new and not (had and had.was) else 0
    waits[path] = fresh[path] = w = Written(t, was, not x or empties, source, who())
    heappush(turns, (w.due, path))


def removed(path, dir_fd=-1):
    fd = None if dir_fd == -1 else dir_fd
    p = full(path, dir_fd)
    if skip(p):
        return
    t = R.now()
    x = ahead(p, t)[1] or look(path, fd)
    if x and x.links == 1:  # else another name keeps the file
        add('drop', t, p, x, who())


def moved(src, dst, src_fd=-1, dst_fd=-1):
    a, b = full(src, src_fd), full(dst, dst_fd)
    if skip(a) or skip(b):
        return
    t = R.now()
    w = ahead(a, t)[0]
    if not w and os.path.isdir(a):
        before_child()  # the folder takes them along
        for p in [p for p in waits if p.startswith(a + '/')]:
            waits[b + p[len(a):]] = waits.pop(p)
            heappush(turns, (waits[b + p[len(a):]].due, b + p[len(a):]))
    x = ahead(b, t)[1] or look(b)
    if x and x.links == 1 and os.lstat(a).st_ino != x.ino:
        add('drop', t, b, x, who())
    if w:
        waits[b] = w
        heappush(turns, (w.due, b))
    add('move', t, b, None, (-1, -1, R.CMD), **{'from': a})


def copied(src, dst):
    if not hasattr(own, 'copies'):
        own.copies = {}
    own.copies.clear()
    own.copies[full(dst)] = full(src)


EVENTS = {'open': opened, 'os.remove': removed, 'os.rename': moved, 'shutil.copyfile': copied,
          'subprocess.Popen': before_child, 'os.system': before_child, 'os.posix_spawn': before_child,
          'os.truncate': lambda path, length: None if isinstance(path, int) else write(full(path)),
          'sqlite3.connect': lambda path: None if path in (':memory:', b':memory:', '') or str(path).startswith('file:') else write(full(path))}


def hook(event, args):
    f = EVENTS.get(event)
    if f is None or not on[0] or getattr(own, 'busy', False):
        return
    if event == 'open' and not args[2] & O_WRITES:  # most are reads
        return
    own.busy = True
    t = R.now()
    try:
        tell(f, args)
    except FileNotFoundError:
        pass  # the call of the program will say so
    except Exception as e:
        gaps[f'A change of a file was not seen: {event}: {type(e).__name__}: {e}'] = None
    finally:
        own.busy = False
        spent[0] += R.now() - t


def at_work(f):
    """Counts the CPU of a call of ours, so that the sampler takes it from the time of the program."""
    def run(*a):
        ts = getattr(R.tls, 'state', None) if R else None
        if ts is None or ts.working:
            return f(*a)
        ts.working = thread_time_ns()
        try:
            return f(*a)
        finally:
            ts.ours += thread_time_ns() - ts.working
            ts.working = 0
    return run


tell = at_work(lambda f, args: f(*args))


# ---------------------------------------------------------------- what a child without a recorder did

def words_of(parts, shell):
    line = parts[0] if shell else parts[2] if len(parts) > 2 and parts[1] == '-c' and os.path.basename(parts[0]) in ('sh', 'bash', 'zsh', 'dash') else None
    if line is not None:
        import shlex
        try:
            parts = shlex.split(line)
        except ValueError:
            return []
    return parts[:65]


@at_work
def started(parts, shell, cwd):
    """What the command line names and is there now."""
    if not on[0]:
        return None
    home = full(cwd) if cwd else os.getcwd()
    words = words_of(parts, shell) or ['']
    paths = [tidy(os.path.join(home, p)) for p in words[1:] if p and p[0] != '-' and chr(0) not in p]
    return R.now(), who(), paths, [p for p in paths if os.path.lexists(p)], tidy(home), os.path.basename(words[0])


@at_work
def ended(pid, seen):
    """A child that left no recording has ended. What it made is looked for where its command line points, and in its folder: only in a folder
    that changed since the child began, so that a command that only reads costs nothing."""
    if not on[0] or seen is None or any(os.path.exists(os.path.join(R.OUT, f'proc-{pid}.json{z}')) for z in ('', '.gz')):
        return
    t0, at, paths, had, home, name = seen
    t = R.now()
    busy, own.busy = getattr(own, 'busy', False), True
    try:
        for p in had:
            if not skip(p) and not os.path.lexists(p):
                add('gone', t, p, None, at, by=name)
        end = t + min(WALK_US, WALKS_US - spent[1])
        todo = []
        for p in dict.fromkeys([*paths, home]):
            if not skip(p):
                x = look(p)
                if x:
                    found(p, x, t0, t, at, name, source(p, p, had))
                elif os.path.isdir(p) and not os.path.islink(p):
                    todo.append((p, p))
        seen_dirs = set()
        while todo:
            d, top = todo.pop()
            if d in seen_dirs or skip(d + '/'):
                continue
            seen_dirs.add(d)
            if R.now() > end:
                gaps['A child without a recorder left more files than perfly looked at, so the disk that it took is at least this.'] = None
                break
            try:
                if os.lstat(d).st_ctime_ns // 1000 < t0 - LAG:
                    continue
                entries = list(os.scandir(d))
            except OSError:
                continue
            for e in entries:
                p = f'{d}/{e.name}'
                if e.is_dir(follow_symlinks=False):
                    todo.append((p, top))
                elif e.is_file(follow_symlinks=False) and (e.inode() > began[2] or not MAC) and e.inode() not in mine:
                    x = look(p)
                    if x:
                        found(p, x, t0, t, at, name, source(p, top, had))
    finally:
        own.busy = busy
        spent[1] += R.now() - t
        spent[0] += R.now() - t


def source(p, top, had):
    """The file that this one is likely a copy of: below another path of the command line, with the same name and size."""
    rest = p[len(top):]
    for q in had:
        if q == top or not rest and os.path.isdir(q):
            continue
        name = '/' + os.path.basename(q)
        for s in {q + rest, q + rest[len(name):] if rest.startswith(name + '/') or rest == name else q + rest}:
            try:
                if s != p and os.lstat(s).st_size == os.lstat(p).st_size:
                    return s
            except OSError:
                pass
    return None


def found(p, x, t0, t, at, name, copy_of):
    if x.new and x.ino not in mine and p not in waits and x.changed >= t0 - LAG:
        add('found', min(t, max(t0, x.changed)), p, x, at, by=name, **({'from': copy_of} if copy_of else {}))
        mine.add(x.ino)


# ---------------------------------------------------------------- start, fork, end

def start(recorder):
    global R
    R = recorder
    marker = os.environ.get('PERFLY_DISK')
    if not marker:
        return
    began[:] = [int(x) for x in marker.split(':')]
    OURS[0] = tidy(os.path.abspath(R.OUT)) + '/'
    try:
        only[0] = private()
    except Exception as e:
        gaps[f'What files share is not known: {type(e).__name__}'] = None
    if not MAC:
        try:
            born[0] = birth()
        except Exception:
            pass  # an older C library: then the last change stands for it
    on[0] = True
    sys.addaudithook(hook)


def forget():
    """After a fork: the parent tells of what it wrote."""
    for d in (ops, waits, fresh, turns, mine, gaps):
        d.clear()
    left_out[0] = spent[0] = spent[1] = 0


@at_work
def stop(t):
    """The last look at each file that this process wrote."""
    if on[0]:
        on[0] = False
        for path, w in list(waits.items()):
            settle(path, w, t)
        if left_out[0]:
            gaps[f'The disk: only the first {MOST:,} changes of files are kept, and {left_out[0]:,} are not.'] = None
        spent[0] += R.now() - t
    return ops


def write_file(out, pid, stack_of, at, root):
    if not ops:
        return
    import json

    def row(o):
        s, n, r = o.pop('who')
        return {**o, 'stack': stack_of(s), 'node': at.get(n, -1), 'root': root(r)}
    path = os.path.join(out, f'disk-{pid}.json')
    with open(path + '.tmp', 'w') as f:
        json.dump({'pid': pid, 'took': spent[0], 'ops': [row(o) for o in ops]}, f, separators=(',', ':'))
    os.replace(path + '.tmp', path)

