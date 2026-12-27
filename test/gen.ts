/** A small event loop that runs scripted requests and writes down what a recorder would see. It also keeps the true path of each
 *  root as it goes forward: every node remembers the path at its creation, and every promise the path at its settle. The engine
 *  must find the same path by walking back through the recording alone.
 *  One thread. Microtasks run first, in order; then the timer or I/O that was ready first. Times are microseconds. */
import type { Recording, Id, IoKind, Node } from '../src/recording.ts';

export type Step =
  | { cpu: number }
  /** A timer or I/O of d, then `await`. The callback burns cb[0], settles the promise, burns cb[1]. */
  | { wait: 'timer' | IoKind; d: number; cb: [number, number] }
  | { all: Step[][] }
  /** A recorded resource. `sync`: when it is free, go on in the same run, with no node. */
  | { hold: Id; sync: boolean; body: Step[] }
  /** A home-made lock or pool: no hold records. */
  | { mutex: Id; body: Step[] }
  /** Work that requests share: the first one starts it, the others await the same promise. */
  | { shared: number; d: number; cb: [number, number] };
export type Script = { name: string; at: number; steps: Step[] };
export type World = { scripts: Script[]; resources: { kind: 'lock' | 'pool'; capacity: number }[]; mutexes: number[] };
/** A change to run the same world again with: CPU of a root k times faster, a wait (`root:index`) k times faster, a resource's size. */
export type Mods = { cpu?: Map<Id, number>; wait?: Map<string, number>; cap?: Map<Id, number> };
export type Path = { t0: number; t1: number; c: string }[];
export type Result = { rec: Recording; truth: Path[]; elapsed: number[]; waits: Map<string, Id> };

export function simulate(w: World, mods: Mods = {}): Result {
  const rec: Recording = {
    meta: { title: 'generated', command: '', date: '', end: 0, machine: '', gaps: [] }, threads: [{ name: 'main', pid: 1, runtime: 'node', loop: true }],
    roots: [], nodes: [], runs: [], resources: w.resources.map((r, i) => ({ name: `res${i}`, kind: r.kind, capacity: mods.cap?.get(i) ?? r.capacity })), holds: [], pauses: [], spans: [], frames: [], stacks: [], samples: [], recorder: [], memory: [], allocs: [], kept: [],
  };
  type Task = { t: number; seq: number; node: Id; go: () => void };
  const { nodes, roots, holds } = rec, macro: Task[] = [], micro: Task[] = [];
  const made: Path[] = [], settled = new Map<Id, Path>(), waiting = new Map<Id, Task[]>(), readyAt = new Map<Id, number>();
  const log: { t0: number; t1: number; root: Id }[] = [], truth: Path[] = [], waits = new Map<string, Id>(), waitN: number[] = [];
  let now = 0, seq = 0, cur: { node: Id; t0: number; p0: Path } | undefined;

  const seg = (t0: number, t1: number, c: string): Path => t1 > t0 ? [{ t0, t1, c }] : [];
  const path = (): Path => [...cur!.p0, ...seg(cur!.t0, now, 'run')];
  const node = (kind: Node['kind'], root: Id, more: Partial<Node> = {}): Id => {
    const n = nodes.push({ kind, type: kind, init: now, creator: cur?.node ?? -1, trigger: -1, root, stack: -1, settled: -1, settler: -1, delay: -1, ...more }) - 1;
    made[n] = cur ? path() : [];
    return n;
  };
  const burn = (d: number) => { now += d / (mods.cpu?.get(nodes[cur!.node].root) ?? 1); };
  const queue = (a: number, b: number, root: Id): Path => {
    const out: Path = [];
    for (let i = log.length - 1; i >= 0 && log[i].t1 > a; i--) out.unshift(...seg(Math.max(log[i].t0, a), Math.min(log[i].t1, b), log[i].root === root ? 'self' : 'queued'));
    return out;
  };
  /** The path that ends where the run of node n starts. */
  const before = (n: Id, S: number): Path => {
    const nd = nodes[n];
    if (nd.kind === 'entry') return [];
    if (nd.kind !== 'reaction') return [...made[n], ...seg(nd.init, readyAt.get(n)!, nd.kind === 'timer' ? 'timer' : nd.io!.kind), ...queue(readyAt.get(n)!, S, nd.root)];
    if (nd.hold != null) return [...made[n], ...seg(nd.init, holds[nd.hold].grant, rec.resources[holds[nd.hold].resource].kind), ...queue(holds[nd.hold].grant, S, nd.root)];
    const p = nodes[nd.trigger];
    if (p.settled <= nd.init) return [...made[n], ...queue(nd.init, S, nd.root)];
    const inner = settled.get(nd.trigger)!.filter(x => x.t1 > nd.init).map(x => ({ t0: Math.max(x.t0, nd.init), t1: x.t1, c: nodes[p.settler].root !== nd.root ? 'foreign' : x.c }));
    return [...made[n], ...inner, ...queue(p.settled, S, nd.root)];
  };
  const promise = (root: Id, more: Partial<Node> = {}) => node('reaction', root, more);
  const settle = (p: Id) => {
    nodes[p].settled = now; nodes[p].settler = cur!.node; settled.set(p, path());
    for (const t of waiting.get(p) ?? []) micro.push(t);
    waiting.delete(p);
  };
  const await_ = (root: Id, p: Id, go: () => void, more: Partial<Node> = {}) => {
    const t = { t: now, seq: seq++, node: node('reaction', root, { trigger: p, ...more }), go };
    if (nodes[p].settled >= 0) micro.push(t); else waiting.set(p, [...(waiting.get(p) ?? []), t]);
    return t.node;
  };
  const timer = (root: Id, kind: 'timer' | IoKind, d: number, go: () => void): Id => {
    const n = node(kind === 'timer' ? 'timer' : 'io', root, kind === 'timer' ? { delay: d } : { io: { kind, detail: '', done: now + d } });
    readyAt.set(n, now + d); macro.push({ t: now + d, seq: seq++, node: n, go });
    return n;
  };
  const key = (root: Id) => `${root}:${waitN[root]++}`;
  const frame = (name: string): Id => { let f = rec.frames.findIndex(x => x.name === name); if (f < 0) { f = rec.frames.push({ name, file: 'app.js', line: 1, kind: 'own' }) - 1; rec.stacks.push([f]); } return f; };
  const res = w.resources.map((r, i) => ({ used: 0, cap: mods.cap?.get(i) ?? r.capacity, q: [] as { h: Id; p: Id }[] }));
  const mx = w.mutexes.map(cap => ({ used: 0, cap, q: [] as Id[] })), sharing = new Map<number, Id>();

  const exec = (root: Id, steps: Step[], i: number, done: () => void): void => {
    if (i === steps.length) return done();
    const s = steps[i], next = () => exec(root, steps, i + 1, done);
    if ('cpu' in s) { burn(s.cpu); next(); }
    else if ('wait' in s) {
      const p = promise(root), k = key(root);
      waits.set(k, timer(root, s.wait, s.d / (mods.wait?.get(k) ?? 1), () => { burn(s.cb[0]); settle(p); burn(s.cb[1]); }));
      await_(root, p, next);
    } else if ('all' in s) {
      const p = promise(root);
      let left = s.all.length;
      for (const b of s.all) exec(root, b, 0, () => { if (!--left) settle(p); });
      await_(root, p, next);
    } else if ('hold' in s) {
      const R = res[s.hold], h = holds.push({ resource: s.hold, root, request: now, grant: -1, release: -1, stack: -1 }) - 1;
      const grant = (x: Id, p: Id) => { holds[x].grant = now; R.used++; if (p >= 0) settle(p); };
      const body = () => exec(root, s.body, 0, () => {
        holds[h].release = now; R.used--;
        if (R.q.length && R.used < R.cap) { const x = R.q.shift()!; grant(x.h, x.p); }
        next();
      });
      const free = R.used < R.cap && !R.q.length;
      if (free && s.sync) { grant(h, -1); body(); }
      else { const p = promise(root); await_(root, p, body, { hold: h }); if (free) grant(h, p); else R.q.push({ h, p }); }
    } else if ('mutex' in s) {
      const M = mx[s.mutex], body = () => exec(root, s.body, 0, () => { const p = M.q.shift(); if (p !== undefined) settle(p); else M.used--; next(); });
      if (M.used < M.cap) { M.used++; body(); }
      else { const stack = frame(`acquire${s.mutex}`), p = promise(root, { stack }); M.q.push(p); await_(root, p, body, { stack }); }
    } else {
      let S = sharing.get(s.shared);
      if (S === undefined) {
        const p = promise(root), k = key(root);
        waits.set(k, timer(root, 'timer', s.d / (mods.wait?.get(k) ?? 1), () => { burn(s.cb[0]); settle(p); burn(s.cb[1]); }));
        const then: Id = await_(root, p, () => { burn(15); sharing.delete(s.shared); settle(then); });
        sharing.set(s.shared, S = then);
      }
      await_(root, S, next);
    }
  };

  w.scripts.forEach((sc, r) => {
    roots.push({ kind: 'http', name: sc.name, t0: -1, t1: -1, first: -1, last: -1, failed: false, attrs: {}, parent: -1 });
    waitN.push(0);
    const n = node('entry', r, { init: sc.at });
    roots[r].first = n;
    macro.push({ t: sc.at, seq: seq++, node: n, go: () => { roots[r].t0 = now; exec(r, sc.steps, 0, () => { roots[r].t1 = now; roots[r].last = cur!.node; truth[r] = path().filter(x => x.t1 > roots[r].t0).map(x => ({ ...x, t0: Math.max(x.t0, roots[r].t0) })); }); } });
  });
  for (;;) {
    let t = micro.shift();
    if (!t) {
      if (!macro.length) break;
      let k = 0;
      for (let i = 1; i < macro.length; i++) if (macro[i].t < macro[k].t || (macro[i].t === macro[k].t && macro[i].seq < macro[k].seq)) k = i;
      t = macro.splice(k, 1)[0]; now = Math.max(now, t.t);
    }
    cur = { node: t.node, t0: now, p0: before(t.node, now) };
    burn(1); // no run has a length of 0, and no event is on the edge between two runs
    t.go();
    rec.runs.push({ node: t.node, thread: 0, t0: cur.t0, t1: now, turn: -1 });
    log.push({ t0: cur.t0, t1: now, root: nodes[t.node].root });
    cur = undefined;
  }
  rec.meta.end = now;
  return { rec, truth, elapsed: roots.map(r => r.t1 < 0 ? -1 : r.t1 - r.t0), waits };
}

export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)), pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] };
}

/** A random world of 3 to 8 requests. `stock` adds home-made locks and pools. `fixed` leaves out the steps whose flow depends on
 *  timing (shared work, a hold that goes on in the same run when it is free), so that a replay can be exact. */
export function world(seed: number, stock: boolean, fixed = false): World {
  const r = rng(seed);
  const wait = (): Step => ({ wait: r.pick(['timer', 'net', 'fs', 'db'] as const), d: r.int(1000, 30000), cb: [r.int(20, 400), r.int(0, 300)] });
  const simple = (): Step => r.int(0, 2) ? wait() : { cpu: r.int(200, 9000) };
  const list = <T>(n: number, f: () => T) => Array.from({ length: n }, f);
  const step = (depth: number): Step => {
    const k = r.int(0, 9);
    if (k < 2) return { cpu: r.int(200, 9000) };
    if (k < 5) return wait();
    if (k < 6 && depth < (fixed ? 1 : 2)) return { all: list(r.int(2, 3), () => list(r.int(1, 2), () => step(depth + 1))) };
    if (k < 8) return stock && r.int(0, 1) ? { mutex: r.int(0, 1), body: list(r.int(1, 2), simple) } : { hold: r.int(0, 1), sync: !r.int(0, 2) && !fixed, body: list(r.int(1, 2), simple) };
    if (k < 9 && !fixed) return { shared: r.int(0, 1), d: r.int(5000, 25000), cb: [r.int(20, 400), r.int(0, 300)] };
    return simple();
  };
  return {
    scripts: list(r.int(3, 8), () => 0).map((_, i) => ({ name: `GET /${i % 3}`, at: r.int(0, 30000), steps: [{ cpu: r.int(50, 500) }, ...list(r.int(1, 5), () => step(0))] })),
    resources: [{ kind: 'lock', capacity: 1 }, { kind: 'pool', capacity: 2 }], mutexes: [1, 2],
  };
}
