/* The disk that a Node program takes: which files it made, changed and deleted, and their bytes. node.mjs calls it around each call of `fs` that changes a file, and
   around each child process. The Python recorder does the same: see python/perfly_disk.py.

   Node cannot ask the file system what a file shares with others. It makes no clone itself: on macOS, its copy is a full one also with COPYFILE_FICLONE. So what this process
   wrote has its blocks for itself. What a program without a recorder left can share them. So the Perl of macOS asks for those files, in one process for each such program.
   Where that gives no answer, the file is marked `most`. */
import { spawnSync } from 'node:child_process';
import { constants, existsSync, lstatSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const run = spawnSync, look0 = lstatSync, list = readdirSync, exists = existsSync, MAC = process.platform === 'darwin', QUIET = { throwIfNoEntry: false };
const LAG = MAC ? 1000 : 10_000; // us: see python/perfly_disk.py
const FIRST = 10, GROW = 50, WALK = 500, WALKS = 2000; // ms: see python/perfly_disk.py
const MOST = +(process.env.PERFLY_MOST_FILES ?? 200_000);

/** For each path, its flags (1: it can share blocks) and the bytes that only it holds, from `getattrlist`. -1: no answer. */
const ASK = `local $/="\\0";while(<STDIN>){chomp;my @r;for my $w(0x200,8){my $l=pack("SSIIIII",5,0,0x80000000,0,0,0,$w);my $b="\\0"x64;my $p=$_;push @r,syscall(220,$p,$l,$b,64,0x21)==0&&(unpack("I6",$b))[5]&$w?unpack("Q",substr($b,24,8)):-1;}print "$r[0] $r[1]\\n"}`;

/** `quietly`: calls something that is not recorded. `now`: the clock, in ms. `us`: what it says, in microseconds since the epoch. `tidy`: the one name of a path. */
export function disk({ out, now, us, tidy, folder, gaps, quietly }) {
  const marker = process.env.PERFLY_DISK, ops = [], waits = new Map(), mine = new Set(); if (!marker) return;
  const [began, dev, first] = marker.split(':').map(Number), OURS = tidy(resolve(out)) + '/', skip = p => p.startsWith(OURS) || p.startsWith('/dev/');
  let left = 0, next = Infinity, took = 0, walked = 0;
  /** A file as it is now: its blocks in bytes, and whether it is new since the recording began. */
  function look(path) {
    let s; try { s = look0(path, QUIET); } catch {} if (!s) return;
    return { ino: s.ino, file: s.isFile(), dir: s.isDirectory(), bytes: s.blocks * 512, size: s.size, links: s.nlink, changed: Math.round(s.ctimeMs * 1000), fresh: MAC && s.dev === dev ? s.ino > first : Math.min(s.ctimeMs, s.birthtimeMs) * 1000 >= began };
  }
  /** Takes off what each of these files shares, where the system tells it. */
  function shares(l) {
    if (MAC && l.length) try { const r = quietly(() => run('/usr/bin/perl', ['-e', ASK], { input: l.map(f => f.path).join('\0'), env: {}, encoding: 'utf8', timeout: 5000, maxBuffer: 1e8 })).stdout.trim().split('\n'); if (r.length === l.length) r.forEach((s, i) => { const [flags, only] = s.split(' ').map(Number), x = l[i].x; if (flags < 0) return; l[i].known = true; if (flags & 1 && only >= 0 && only < x.bytes) { x.of = x.bytes; x.bytes = only; } }); } catch {}
  }
  const file = path => { const x = look(path); return x?.file ? x : undefined; };
  function add(op, t, path, x, span, more) {
    if (ops.length >= MOST) { left++; return; }
    ops.push({ op, t, path, ...more, ...(x ? { ino: x.ino, bytes: x.bytes, ...(x.of ? { of: x.of } : {}), ...(x.fresh ? {} : { old: 1 }), ...(mine.has(x.ino) ? {} : { made: x.changed }), ...(!MAC && more?.from ? { most: 1 } : {}) } : {}), span }); // elsewhere, a copy can share its blocks
    if (op === 'drop') mine.delete(x.ino); // Linux gives the number to the next file
  }
  /** Reads what a written file holds now. */
  function settle(path, w) {
    const x = file(path); if (!x) return; const t = us(now());
    if (w.bytes < 0 && !w.full && x.bytes === w.was) w.bytes = x.bytes; // opened, and as large as before
    if (x.bytes !== w.bytes) { add('put', Math.min(t, Math.max(us(w.t), x.changed)), path, x, w.span, { ...(w.from ? { from: w.from } : {}), ...(w.was ? { was: w.was } : {}), ...(w.full ? { full: 1 } : {}) }); mine.add(x.ino); w.due = now() + (w.bytes < 0 ? FIRST : GROW); w.bytes = x.bytes; w.full = false; }
    else w.due = now() + Math.max(FIRST, now() - w.t); // one that does not grow is asked for less and less
    next = Math.min(next, w.due); return x;
  }
  const written = (path, span, had, full, from) => ({ t: now(), due: 0, bytes: -1, was: had && !had.fresh && !waits.get(path)?.was ? had.bytes : 0, full: full || !had, from, span });
  /** All files below a folder, or the file itself, each with its path from there. */
  function* below(top, end = Infinity, deeper = () => true) {
    const open = ['']; while (open.length) {
      const d = open.pop(); if (now() > end) { gaps.push('A child without a recorder left more files than perfly looked at, so the disk that it took is at least this.'); return; }
      if (!deeper(top + d)) continue; let l; try { l = list(top + d, { withFileTypes: true }); } catch { continue; }
      for (const e of l) { const p = `${d}/${e.name}`; if (e.isDirectory()) open.push(p); else if (e.isFile()) yield p; }
    }
  }
  /** Times our own work: it is in the time of the program. */
  const ours = f => (...a) => { const t = now(); try { return f(...a); } catch (e) { const g = `A change of a file was not seen: ${e.message}`; if (!gaps.includes(g)) gaps.push(g); } finally { took += now() - t; } };

  /** Before a call of `fs`. `a`: its arguments, `pathOf`: the full path that one of them names. Gives what to do when the call has ended, with its span. */
  const before = ours((m, a, pathOf, writes) => {
    const at = x => { const p = pathOf(x); return p && tidy(p); }, p = at(a[0]); m = m.replace('Sync', ''); if (!p || skip(p)) return;
    if (/^(writeFile|appendFile|truncate|open)$/.test(m)) {
      const x = look(p), flag = m === 'open' ? a[1] : typeof a[2] === 'object' ? a[2]?.flag : undefined, empties = typeof flag === 'number' ? (flag & constants.O_TRUNC) !== 0 : m === 'writeFile' ? !/^a|^r/.test(flag ?? 'w') : m === 'open' && /^w/.test(flag ?? ''); if (x && !x.file || m === 'open' && !writes(a[1])) return;
      return ours(span => { const w = written(p, span, x, empties); if (settle(p, w)) waits.set(p, w); });
    }
    if (m === 'copyFile') { const to = at(a[1]), x = to && look(to); return to && !skip(to) ? ours(span => { settle(to, written(to, span, x, true, p)); }) : undefined; }
    if (m === 'cp') {
      const to = at(a[1]), t = us(now()), x = to && look(to); if (!to || skip(to)) return;
      return ours(span => { const y = look(to); if (y?.file) settle(to, written(to, span, x, true, p)); else if (y?.dir) for (const r of below(to)) { const z = file(to + r); if (z && z.changed >= t - LAG) settle(to + r, written(to + r, span, z.fresh ? undefined : z, true, p + r)); } });
    }
    if (m === 'rename') {
      const to = at(a[1]); if (!to || skip(to)) return; const w = waits.get(p), x = file(to), had = file(p); if (w) settle(p, w); if (waits.has(to)) settle(to, waits.get(to));
      return ours(span => {
        if (look(p)) return; if (x && x.links === 1 && x.ino !== had?.ino) { waits.delete(to); add('drop', us(now()), to, x, span, mine.has(x.ino) ? {} : { most: 1 }); }
        add('move', us(now()), to, undefined, span, { from: p }); for (const [k, v] of [...waits]) if (k === p || k.startsWith(p + '/')) { waits.delete(k); waits.set(to + k.slice(p.length), v); }
      });
    }
    if (/^(unlink|rm|rmdir)$/.test(m)) {
      const x = look(p), all = []; if (!x || x.dir && m !== 'rm') return; const one = (q, y) => { const w = waits.get(q); if (w) y = settle(q, w) ?? y; if (y && y.links === 1) all.push([q, y]); };
      if (x.file) one(p, x); else if (x.dir) for (const r of below(p)) one(p + r, file(p + r));
      return ours(span => { const whole = !look(p), t = us(now()); for (const [q, y] of all) if (whole || !look(q)) { waits.delete(q); add('drop', t, q, y, span, mine.has(y.ino) ? {} : { most: 1 }); } });
    }
  });
  /** A file that was open has been closed. */
  const closed = ours(span => { for (const [p, w] of waits) if (w.span === span) { settle(p, w); return; } });
  const poll = ours(() => { const t = now(); next = Infinity; let n = 0; for (const [p, w] of waits) { if (w.due <= t && n++ < 200 && !settle(p, w)) waits.delete(p); else next = Math.min(next, w.due); } });

  /** A child process is about to start. Gives what to do when it has ended: what a child without a recorder made is looked for where its command line points and in its folder. */
  const child = ours((args, cwd) => {
    let words = args; if (/^(ba|z|da)?sh$/.test(basename(args[0] ?? '')) && args[1] === '-c') words = (args[2]?.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? []).map(w => w.replace(/^(["'])(.*)\1$/, '$2'));
    const t = us(now()), name = basename(words[0] ?? ''), home = tidy(cwd ?? folder()), paths = [...new Set(words.slice(1, 65).filter(w => w && w[0] !== '-' && !w.includes('\0')).map(w => tidy(resolve(home, w))))], had = paths.filter(p => look(p));
    /** The file that this one is likely a copy of: below another path of the command line, with the same name and size. */
    const source = (p, top, size) => { const rest = p.slice(top.length); for (const q of had) if (q !== top) for (const s of [q + rest, rest.startsWith(`/${basename(q)}`) ? q + rest.slice(basename(q).length + 1) : '']) if (s && s !== p) { const y = file(s); if (y?.size === size) return s; } };
    return ours((span, pid) => {
      if (['', '.gz'].some(z => exists(join(out, `proc-${pid}.json${z}`)))) return;
      const end = us(now()), all = [], until = now() + Math.min(WALK, WALKS - walked), from = now();
      for (const p of had) if (!skip(p) && !look(p)) add('gone', end, p, undefined, span, { by: name });
      const one = (p, top) => { const x = file(p); if (!x?.fresh || mine.has(x.ino) || waits.has(p) || x.changed < t - LAG) return; const s = source(p, top, x.size); all.push({ path: p, x, s }); };
      for (const p of new Set([...paths, home])) { const x = look(p); if (!x || skip(p)) continue; if (x.file) one(p, p); else if (x.dir) for (const r of below(p, until, d => !skip(d + '/') && look(d)?.changed >= t - LAG)) one(p + r, p); }
      shares(all); for (const { path, x, s, known } of all) if (!mine.has(x.ino)) { add('found', Math.min(end, Math.max(t, x.changed)), path, x, span, { by: name, ...(known ? {} : { most: 1 }), ...(s ? { from: s } : {}) }); mine.add(x.ino); }
      walked += now() - from;
    });
  });
  return { before, closed, child, poll: t => { if (t >= next) poll(); },
    /** The last look. Gives the changes, where `row` turns a span into its stack, its node and its root. */
    stop: ours(() => { for (const [p, w] of waits) settle(p, w); waits.clear(); next = Infinity; }),
    file: row => { if (left) gaps.push(`The disk: only the first ${MOST.toLocaleString('en')} changes of files are kept, and ${left.toLocaleString('en')} are not.`); return ops.length ? { pid: process.pid, took: Math.round(took * 1000), ops: ops.map(({ span, ...o }) => ({ ...o, ...row(span) })) } : undefined; } };
}
