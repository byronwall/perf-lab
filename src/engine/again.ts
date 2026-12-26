/** The same file, folder, command or query, asked for many times. It reads the recorded calls and no ledger, and changes no other finding.
 *  What a call is about was decided by the recorder, at the call: a file has its one name, `how` it was read, and `v`, which goes up when it
 *  changes. A command has `key`, a number for all that decides its answer. A call without them is not compared: nothing here looks at a name to
 *  find out if two calls are the same. What a command or a query reads is not known, so it counts only while no recorded change came. */
import type { Id, Span, Us } from '../recording.ts';
import { frameKey, frameText, site, where, type Graph } from './graph.ts';
import { ms, type Finding } from './findings.ts';

/** `id` is R1, R2, ...: a list of its own, ranked by the number of calls, which do not compare with milliseconds.
 *  `minor`: each request asks once, so it is waste only if an old answer is good enough, or the call is a command that can have changed
 *  something each time. The title is a question. */
export type Again = Omit<Finding, 'kind'> & { kind: 'again'; /** Calls after the first, over all affected roots. */ again: number; /** The most calls for one thing in one root. */ most: number; name: string; verb: Verb; /** Every file, folder, command or query of it. */ whats: string[]; /** The same in `counts`. */ labels: string[] };
export type Asked = { /** Reads, listings, commands and queries that were looked at. */ asks: number; /** How many of them are queries. */ queries: number; findings: Again[];
  /** Things that one root asked for often enough while something was open that the recorder can not look into. They are no finding. */ hidden: number;
  /** By `label`: the most calls in one root, also of those that are no repeat, and the text. */ counts: Map<string, { n: number; text: string }>;
  /** Files and folders that the program made. It can give them another name the next time. */ made: Set<string> };

const READ: Record<string, string> = { readFile: 'read', readFileSync: 'read', readdir: 'list', readdirSync: 'list', stat: 'look at', access: 'look at' };
/** Commands that change nothing. After any other command, a file can be different. */
const LOOKS = /^(\S*\/)?(git (--version|rev-parse|status|log|show|diff|ls-files|ls-tree|cat-file|merge-base|for-each-ref|branch --show-current|config --get)\b|(ps|ls|which|uname) |gh (pr|issue|run|repo) (view|list|status)\b)/;
/** These read what other programs and machines change all the time, which no recorder sees. */
const OUTSIDE = /^(\S*\/)?(ps|gh) /;
const LEAST = 3, LEAST_QUERIES = 8, LEAST_ROOTS = 10, POLL = 2_000, NEVER = Number.MAX_SAFE_INTEGER;
type Verb = 'read' | 'list' | 'look at' | 'run' | 'send';
type Ask = { sp: Span; verb: Verb; what: string; /** Equal for two calls that ask one thing. */ id: string; /** Goes up when the answer can be another one. */ ver: string; /** The same thing in another recording. */ label?: string; wake: string; /** The answer can be another one, and nobody knows. */ dark: boolean; n: number; us: Us };

export const mid = (t: string) => t.length <= 120 ? t : `${t.slice(0, 70)} … ${t.slice(-45)}`;
export const times = (n: number) => n === 1 ? 'once' : n === 2 ? 'twice' : `${n.toLocaleString('en-US')} times`;
const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const does = (v: Verb) => v === 'look at' ? 'looks at' : `${v}s`;
const size = (l: Ask[]) => l.reduce((s, x) => s + x.n, 0);
const escaped = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NOUNS: Record<Verb, string> = { read: 'files', list: 'folders', 'look at': 'files', run: 'commands', send: 'queries' };

export function again(g: Graph): Asked {
  const { roots, spans, nodes, runs, threads } = g.rec;
  // What can change the answer of a command or a query, in the order of time: `fs`, `cmd`, `net` and `db`, and `own:key` for one command.
  type Event = { t: Us; f: () => void };
  const events: Event[] = [], asks: Ask[] = [], changed = new Map<string, number>(), open = new Map<string, number>(), failed = new Map<string, number>(), woke = new Map<Id, number>(), recorded = new Set(threads.filter(t => t.runtime === 'node').map(t => t.pid)), made = new Set<string>();
  let watch = 0;
  const bump = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by), sum = (m: Map<string, number>, ks: string[]) => ks.reduce((s, k) => s + (m.get(k) ?? 0), 0);
  /** An answer from before, during and after a change can differ. `seen`: what it does meanwhile is recorded too. */
  const change = (ks: string[], t0: Us, t1: Us, seen = false) => events.push({ t: t0, f: () => { for (const k of ks) { bump(changed, k); if (!seen) bump(open, k); } } }, { t: t1, f: () => { for (const k of ks) { bump(changed, k); if (!seen) bump(open, k, -1); } } });
  const ask = (sp: Span, verb: Verb, what: string, id: string | undefined, on: string[], own = '', v = '') => {
    let x: Ask, ver = ''; const { times: n, us } = sp.attrs, now = () => `${sum(changed, on) - sum(changed, [own])}`;
    events.push({ t: sp.t0, f: () => { ver = now(); asks.push(x = { sp, verb, what, id: `${verb}\n${id ?? `?${what}`}`, ver: `${v} ${ver} ${failed.get(own) ?? 0}`, label: labelOf(sp, verb, what), wake: `${woke.get(sp.root) ?? 0}.${watch}`,
      dark: id === undefined || sum(open, on) > sum(open, [own]), n: +(n ?? 1), us: +(us ?? (sp.t1 < 0 ? Infinity : sp.t1) - sp.t0) }); } }, { t: sp.t1 < 0 ? NEVER : sp.t1, f: () => { if (now() !== ver) x.dark = true; } }); // it changed while the call was open
  };
  /** mkdtemp puts six letters or digits behind the name that it gets, which the recorder writes as XXXXXX. */
  const temps = [...new Set(spans.filter(s => s.attrs?.io === 'fs' && /^mkdtemp.*XXXXXX$/.test(s.name)).map(s => s.name.slice(s.name.indexOf(' ') + 1, -6)))].map(p => new RegExp(`(${escaped(p)})[A-Za-z0-9]{6}(?![A-Za-z0-9])`, 'g'));
  const home = g.rec.meta.home && new RegExp(`${escaped(g.rec.meta.home)}(?![^/\\s'"])`, 'g'); // another checkout is the same program
  const known = new Map<string, string>(), steady = (t: string) => { let s = known.get(t); if (s === undefined) known.set(t, s = temps.reduce((s, r) => s.replace(r, '$1*'), home ? t.replace(home, '.') : t)); return s; };
  /** No label when the text does not say all: a command that was cut. */
  const labelOf = (sp: Span, verb: Verb, what: string) => sp.root < 0 || !roots[sp.root] || sp.attrs.cut ? undefined : `${roots[sp.root].name} ${does(verb)} ${steady(what)}${sp.attrs.env ? ' with other variables' : ''}`;
  for (const sp of spans) {
    const io = sp.attrs?.io, { t0 } = sp, t1 = sp.t1 < 0 ? NEVER : sp.t1;
    if (io === 'fs') {
      const at = sp.name.indexOf(' '), op = sp.name.slice(0, at), path = sp.name.slice(at + 1), verb = READ[op] as Verb | undefined, { v, how, write, open, to } = sp.attrs;
      if (verb && path === 'an open file') continue;
      if (verb && !write) { ask(sp, verb, path, v === undefined ? undefined : `${path}\n${how ?? ''}`, [], '', `${v}`); continue; }
      if (op.startsWith('open') && !write) continue; // it did not open
      for (const p of [path, to]) if (p) made.add(steady(`${p}`));
      // Nobody sees what goes through a file that is open for writing, and not always when it is closed.
      change(['fs'], t0, op.startsWith('open') ? open === undefined ? NEVER : t1 + +open : t1);
    } else if (io === 'child') {
      const { key, cwd, exit, pid } = sp.attrs, own = key === undefined ? '' : `own:${key}`; ask(sp, 'run', cwd ? `${sp.name} in ${cwd}` : sp.name, key === undefined ? undefined : `${key}`, ['fs', 'cmd', 'net', 'db'], own);
      if (!LOOKS.test(sp.name)) change(own ? ['cmd', own] : ['cmd'], t0, t1, recorded.has(+pid));
      if (own) events.push({ t: t1, f: () => { if (exit !== 0) bump(failed, own); } }); // a command that failed runs again for a reason
    } else if (io === 'db') {
      if (/^\s*(select|with|values|pragma[^=]*$)/i.test(sp.name) && !/\b(insert|update|delete)\b/i.test(sp.name)) { const text = sp.name.replace(/\s+/g, ' ').trim(); ask(sp, 'send', text, `${text}\n${sp.attrs.db}`, ['db', 'cmd', 'net']); } else change(['db'], t0, t1);
    } else if (io === 'net' && !/^(GET|HEAD) /.test(sp.name)) change(['net'], t0, t1, true); // another program can do what it was asked for
  }
  // Node does not load the recorder in a worker that is made from text, and one that is stopped writes no file. Nobody knows what those change.
  const workers = nodes.flatMap((nd, n) => nd.type === 'WORKER' ? [n] : []);
  if (workers.length > threads.filter(t => t.name.startsWith('worker ')).length) for (const n of workers) { const last = g.nrAt[n + 1] - 1; change(['fs', 'cmd', 'net', 'db'], nodes[n].init, last >= g.nrAt[n] ? runs[g.nr[last]].t1 : NEVER); }
  if (!events.length) return { asks: 0, queries: 0, findings: [], hidden: 0, counts: new Map(), made };
  // Code that waits a while and asks again, or asks when the system says that something changed, wants a new answer.
  nodes.forEach((nd, n) => {
    if (nd.kind === 'timer' ? nd.delay < POLL && nd.delay >= 0 : !/^(FSEVENT|STATWATCHER)/.test(nd.type)) return;
    for (let k = g.nrAt[n]; k < g.nrAt[n + 1]; k++) events.push({ t: runs[g.nr[k]].t0, f: nd.kind === 'timer' ? () => woke.set(nd.root, (woke.get(nd.root) ?? 0) + 1) : () => watch++ });
  });
  events.sort((a, b) => a.t - b.t); for (const e of events) e.f();

  /** The line that asked, from the first of the calls that has one. */
  const lineIn = (l: Ask[]) => { let x = lineOf(l[0].sp); for (let i = 1; x.frame < 0 && i < Math.min(l.length, 20); i++) { const y = lineOf(l[i].sp); if (y.frame >= 0) x = y; } return x; };
  /** Else the place where the code that runs was made. */
  const lineOf = (sp: Span): { frame: Id; text: string; key: string } => {
    const f = site(g.rec, sp.stack ?? -1); if (f >= 0) return { frame: f, text: frameText(g.rec, f), key: frameKey(g.rec, f) };
    const text = where(g, sp.node); return { frame: -1, text: text && `code that began at ${text}`, key: text.replace(/:\d+\)/, ')') };
  };

  /** One thing in one root, also when a call for it can not be compared. */
  const askedFor = (x: Ask) => `${x.sp.root}\n${x.verb === 'run' ? x.id : `${x.verb}\n${x.what}`}`;
  const mine = new Map<string, Ask[]>(), all = new Map<string, number>(), counts: Asked['counts'] = new Map(), versions = new Map<string, Set<string>>();
  for (const x of asks) if (x.sp.root >= 0 && roots[x.sp.root]) {
    const { root } = x.sp, k = `${root}\n${x.id}\n${x.ver}\n${x.wake}`, l = mine.get(k), v = askedFor(x); if (l) l.push(x); else mine.set(k, [x]);
    (versions.get(v) ?? versions.set(v, new Set()).get(v)!).add(x.ver);
    if (x.label) { const k = `${root}\n${x.label}`, c = counts.get(x.label) ?? counts.set(x.label, { n: 0, text: steady(x.what) }).get(x.label)!; bump(all, k, x.n); c.n = Math.max(c.n, all.get(k)!); }
  }
  type Group = { name: string; verb: Verb; tier: 'one' | 'item' | 'each' | 'act'; line: ReturnType<typeof lineOf>; whats: Map<string, Ask>; per: Map<Id, Ask[][]> };
  const groups = new Map<string, Group>(), once = new Map<string, Ask[][]>();
  const add = (tier: Group['tier'], l: Ask[], line = lineIn(l)) => {
    const { sp, verb, id } = l[0], name = roots[sp.root].name, k = `again|${tier}|${verb}|${name}|${line.key}`;
    const x = groups.get(k) ?? groups.set(k, { name, verb, tier, line, whats: new Map(), per: new Map() }).get(k)!;
    x.whats.set(id, l[0]); (x.per.get(sp.root) ?? x.per.set(sp.root, []).get(sp.root)!).push(l);
  };
  let hidden = 0;
  for (const all of mine.values()) {
    const verb = all[0].verb;
    // Commands that run side by side with one command line are workers.
    let end = -1; const row = verb !== 'run' ? all : all.filter(x => x.sp.t0 >= end && (end = x.sp.t1 < 0 ? Infinity : x.sp.t1, true)), l = row.filter(x => !x.dark), { root } = row[0].sp, least = verb === 'send' ? LEAST_QUERIES : LEAST;
    if (size(row) >= least && size(l) < least) hidden++;
    if (size(l) >= least) add(verb === 'send' ? 'item' : verb === 'run' && (!LOOKS.test(l[0].sp.name) || OUTSIDE.test(l[0].sp.name)) ? 'act' : 'one', l);
    // To look at a file or to list a folder is how a program finds out if an old answer still holds. So only these two, and not in a command.
    else if ((verb === 'read' || verb === 'run') && size(row) < LEAST && l.length === row.length && roots[root].kind !== 'command') { const k = `${roots[root].name}\n${row[0].id}\n${row[0].ver}`, o = once.get(k); if (o) o.push(row); else once.set(k, [row]); }
  }
  for (const l of once.values()) if (new Set(l.map(x => x[0].sp.root)).size >= LEAST_ROOTS) { const line = lineIn(l.flat()); for (const x of l) add('each', x, line); }

  const out: Again[] = [];
  for (const [key, x] of groups) {
    const each = x.tier === 'each', act = x.tier === 'act', { verb, name, line } = x;
    /** The time in which one of the calls after the first was open. Calls at one time count once. */
    const cost = [...x.per].map(([root, ls]) => {
      const iv = ls.flatMap(l => l.map((a, i) => [a.sp.t0, Math.min(a.sp.t0 + a.us * (each || i ? 1 : 1 - 1 / a.n), roots[root].t1 < 0 ? g.rec.meta.end : roots[root].t1)])).sort((a, b) => a[0] - b[0]);
      let us = 0, to = -Infinity; for (const [a, b] of iv) { us += Math.max(0, b - Math.max(a, to)); to = Math.max(to, b); }
      return { root, us, n: ls.reduce((s, l) => s + size(l) - 1, 0), most: Math.max(...ls.map(size)) };
    }).sort((a, b) => b.most - a.most || b.n - a.n || b.us - a.us);
    // The title says what the example did, and no other request had more calls for one thing.
    const ex = cost[0], l = x.per.get(ex.root)!.reduce((a, b) => size(b) > size(a) ? b : a), whats = each ? x.whats : new Set(x.per.get(ex.root)!.map(l => l[0].id)), one = whats.size === 1, first = l[0].what, E = roots[ex.root].t1 < 0 ? 0 : roots[ex.root].t1 - roots[ex.root].t0, us = cost.reduce((s, c) => s + c.us, 0);
    const n = each ? [...x.per.values()].flat().reduce((s, l) => s + size(l), 0) - x.whats.size : cost.reduce((s, c) => s + c.n, 0), what = one ? mid(first) : `${whats.size.toLocaleString('en-US')} ${NOUNS[verb]}`;
    const changes = !each && x.per.get(ex.root)!.some(l => versions.get(askedFor(l[0]))!.size > 1); // it changed in between, also when the calls before that were few
    const title = act ? `Does ${name} need to run ${one ? what : `the same ${what}`} ${one ? '' : 'up to '}${times(ex.most)}${one ? '' : ' each'} in one request?` : each ? `Does ${name} need to ${verb} ${what} each time? ${count(cost.length, 'request')} did.`
      : verb === 'send' ? one ? `${name} sends one query ${times(ex.most)} in one request.` : `${name} sends ${what} up to ${times(ex.most)} each in one request.`
      : `${name} ${does(verb)} ${one ? what : `the same ${what}`} ${one ? '' : 'up to '}${times(ex.most)}${one ? '' : ' each'} in one request${changes ? ' with no change in between' : ''}.`;
    const evidence = [{ text: `${verb === 'send' ? `The query is ${mid(l[0].what)}. ` : one ? '' : `One of them is ${mid(l[0].what)}. `}${line.text ? `The call is in ${line.text}.` : 'The line of the call is not known.'}`, root: ex.root, node: l[0].sp.node, t0: l[0].sp.t0, t1: l.at(-1)!.sp.t1, ...(line.frame >= 0 ? { frame: line.frame } : {}) }];
    if (!each) evidence.push({ text: `${name} #${ex.root} made ${count(ex.n, 'call')} after the first${cost.length > 1 ? `. ${count(cost.length, 'request')} made ${n.toLocaleString('en-US')} in all${x.whats.size > whats.size ? `, for ${x.whats.size.toLocaleString('en-US')} ${NOUNS[verb]}` : ''}` : ''}.`, root: ex.root, node: -1, t0: l[0].sp.t0, t1: l.at(-1)!.sp.t1 });
    out.push({
      id: '', key, kind: 'again', title, evidence, known: 'inferred', certain: { measured: 0, inferred: us, bound: 0 },
      how: verb === 'send' ? 'The recorder saw each call. It does not see the values of a query, so the answers can differ.' : verb === 'run' ? `The recorder saw each call: the same arguments, folder, environment and input. No recorded write${act ? ' or other command' : ''} came between them that could change the answer.` : `The recorder saw each call, and looked at the ${verb === 'list' ? 'folder' : 'file'} before and after it. It did not change between them.`,
      saving: { us, worst: ex.us, verdict: 'bound', replayed: false, text: each ? `Up to ${ms(us)} over all requests, if an old answer is good enough.` : `${count(ex.n, 'call')} in this request. They were open for ${ms(ex.us)}${E ? ` of its ${ms(E)}` : ''}.` },
      limits: act && OUTSIDE.test(first) ? 'It asks for what other programs change. The recorder does not see that, so each answer can be new.' : act ? 'The recorder does not know this command. If it changes something, each run is needed.' : verb === 'send' ? 'A test on this machine makes a query look cheap. Over a network each one waits.' : `${verb === 'run' ? 'The recorder does not see a change by another program. ' : ''}A call's time includes its wait for the loop.`,
      next: act ? 'If it only gives an answer, run it once in a request, and pass the result on.' : each ? `If it changes rarely, keep the result and ${verb} it again only when it changed.` : verb === 'send' ? 'Send one query for all the items.' : `${verb === 'look at' ? 'Look at' : verb[0].toUpperCase() + verb.slice(1)} ${one ? 'it' : 'each'} once ${changes ? 'after each change' : 'in a request'}, and pass the result on.`,
      roots: cost.map(c => c.root), exemplar: ex.root, at: [l[0].sp.t0, l.at(-1)!.sp.t1], minor: each || act, cost: cost.map(c => ({ root: c.root, us: c.us })), weight: 0, again: n, most: ex.most, name, verb, whats: [...x.whats.values()].map(a => a.what), labels: [...new Set([...x.whats.values()].flatMap(a => a.label ?? []))],
    });
  }
  out.sort((a, b) => +a.minor - +b.minor || b.again - a.again || (a.key < b.key ? -1 : 1)).forEach((f, i) => f.id = `R${i + 1}`);
  return { asks: size(asks), queries: size(asks.filter(x => x.verb === 'send')), findings: out, hidden, counts, made };
}
