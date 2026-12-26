/** The same file, folder, command or query, asked for many times. It reads the recorded calls and no ledger, and changes no other finding.
 *  The recording does not hold the answers. That an answer was the same is inferred: the recorder would have seen what could change it. So a
 *  call counts only when nothing that it depends on changed since the last one, and nothing that the recorder can not look into was open. */
import type { Id, Span, Us } from '../recording.ts';
import { frameKey, frameText, site, where, type Graph } from './graph.ts';
import { ms, type Finding } from './findings.ts';

/** `id` is R1, R2, ...: a list of its own, ranked by the number of calls, which do not compare with milliseconds.
 *  `minor`: each request asks once, so it is waste only if an old answer is good enough, or the call is a command that can have changed
 *  something each time. The title is a question. */
export type Again = Omit<Finding, 'kind'> & { kind: 'again'; /** Calls after the first, over all affected roots. */ again: number; /** The most calls for one thing in one root. */ most: number; name: string; verb: Verb; /** Every file, folder, command or query of it. */ whats: string[] };
export type Asked = { /** Reads, listings, commands and queries that were looked at. */ asks: number; /** How many of them are queries. */ queries: number; findings: Again[];
  /** Things that one root asked for often enough while something was open that the recorder can not look into. They are no finding. */ hidden: number;
  /** By `countKey`: the most calls in one root, also of those that are no repeat. */ counts: Map<string, number> };

const READ: Record<string, string> = { readFile: 'read', readFileSync: 'read', readdir: 'list', readdirSync: 'list', stat: 'look at', access: 'look at' };
/** Commands that change nothing. After any other command, a file can be different. */
const LOOKS = /^(\S*\/)?(git (--version|rev-parse|status|log|show|diff|ls-files|ls-tree|cat-file|merge-base|for-each-ref|branch --show-current|config --get)\b|(ps|ls|which|uname) |gh (pr|issue|run|repo) (view|list|status)\b)/;
/** These read what other programs and machines change all the time, which no recorder sees. */
const OUTSIDE = /^(\S*\/)?(ps|gh) /;
const LEAST = 3, LEAST_QUERIES = 8, LEAST_ROOTS = 10, POLL = 2_000, NEVER = Number.MAX_SAFE_INTEGER;
type Verb = 'read' | 'list' | 'look at' | 'run' | 'send';
type Ask = { sp: Span; verb: Verb; what: string; /** Equal for two calls that must get one answer. */ key: string; wake: string; /** Something was open that can change the answer at any time. */ dark: boolean; n: number; us: Us };

/** The parts of a path, as the disk of a Mac compares them. */
const parts = (p: string) => { const out: string[] = []; for (const x of p.normalize().toLowerCase().split('/')) if (x === '..' && out.length && out.at(-1) !== '..') out.pop(); else if (x && x !== '.') out.push(x); return out.map(x => x === '..' ? '' : x); };
export const mid = (t: string) => t.length <= 120 ? t : `${t.slice(0, 70)} … ${t.slice(-45)}`;
export const times = (n: number) => n === 1 ? 'once' : n === 2 ? 'twice' : `${n.toLocaleString('en-US')} times`;
const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const does = (v: Verb) => v === 'look at' ? 'looks at' : `${v}s`;
const size = (l: Ask[]) => l.reduce((s, x) => s + x.n, 0);
/** The part of a temporary name that a program makes new each time: a UUID, a long number, or the last six characters, as mkdtemp has them. */
const steady = (n: string) => n.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{5,}/gi, '*').replace(/^tmp[a-z0-9_]{8}$/, 'tmp*').replace(/(?=[a-z]*[A-Z\d])[A-Za-z\d]{6}(?=(\.\w+)?$)/, '*');
/** The same for two recordings of one program: what is in a temporary folder has another name each time. */
export const countKey = (name: string, verb: Verb, what: string) => `${name} ${does(verb)} ${what.replace(/(?<=^|[\s'"=:])(?:\/private)?(?:\/var\/folders\/[^/\s]+\/[^/\s]+\/T|\/tmp)\/([^/\s]+)/g, (_, n: string) => `(temporary)/${steady(n)}`)}`;
const NOUNS: Record<Verb, string> = { read: 'files', list: 'folders', 'look at': 'files', run: 'commands', send: 'queries' };

export function again(g: Graph): Asked {
  const { roots, spans, nodes, runs, threads } = g.rec, pidOf = (n: Id) => n >= 0 && g.nrAt[n] < g.nrAt[n + 1] ? threads[runs[g.nr[g.nrAt[n]]].thread].pid : -1;
  // What can change an answer, in the order of time. Each change has names: `f:` a file and `in:` a folder by the last part of its path,
  // since two processes can name one file differently, and `fs` for any file, `tree` for one that can move others, `cmd`, `net` and `db`.
  type Event = { t: Us; f: () => void };
  const events: Event[] = [], asks: Ask[] = [], changed = new Map<string, number>(), open = new Map<string, number>(), failed = new Map<string, number>(), woke = new Map<Id, number>(), recorded = new Set(threads.filter(t => t.runtime === 'node').map(t => t.pid));
  let watch = 0;
  const bump = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) ?? 0) + by), sum = (m: Map<string, number>, ks: string[]) => ks.reduce((s, k) => s + (m.get(k) ?? 0), 0);
  /** An answer from before, during and after a change can differ. `seen`: what it does meanwhile is recorded too. */
  const change = (ks: string[], t0: Us, t1: Us, seen = false) => events.push({ t: t0, f: () => { for (const k of ks) { bump(changed, k); if (!seen) bump(open, k); } } }, { t: t1, f: () => { for (const k of ks) { bump(changed, k); if (!seen) bump(open, k, -1); } } });
  const ask = (sp: Span, verb: Verb, what: string, on: string[], own?: string) => events.push({ t: sp.t0, f: () => {
    const { cwd, env, db, deep, input, times: n, us } = sp.attrs, not = own ? [own] : [];
    asks.push({ sp, verb, what: cwd ? `${what} in ${cwd}` : what, key: [verb, what, cwd, env, db, deep, sum(changed, on) - sum(changed, not), own && failed.get(own)].join('\n'), wake: `${woke.get(sp.root) ?? 0}.${watch}`,
      dark: !!input || (verb === 'run' && /\s--?(stdin|batch)\b/.test(what)) || sum(open, on) > sum(open, not), n: +(n ?? 1), us: +(us ?? (sp.t1 < 0 ? Infinity : sp.t1) - sp.t0) });
  } });
  for (const sp of spans) {
    const io = sp.attrs?.io, { t0 } = sp, t1 = sp.t1 < 0 ? NEVER : sp.t1;
    if (io === 'fs') {
      const at = sp.name.indexOf(' '), op = sp.name.slice(0, at), path = sp.name.slice(at + 1), known = path !== 'an open file', p = parts(path), last = p.at(-1) ?? '', verb = READ[op] as Verb | undefined;
      // A path with no folder is in the current one, whatever that is called, so it counts for each folder.
      if (verb) { if (known && !/^\/(dev|proc)\//.test(path)) ask(sp, verb, path, ['tree', 'cmd', 'net', `f:${last}`, `in:${last}`, ...(verb === 'read' ? [] : ['in:']), ...(sp.attrs.deep || !last ? ['fs'] : [])]); }
      else if (op.startsWith('open')) { if (sp.attrs.write) change(['fs', `f:${last}`, `in:${p.at(-2) ?? ''}`], t0, sp.attrs.open === undefined ? NEVER : t1 + +sp.attrs.open); } // nobody sees what goes through it, and not always when it is closed
      else change(!known || /^(rename|copyFile|cp|rm|link|symlink)/.test(op) ? ['fs', 'tree'] : ['fs', `f:${last}`, ...(op.startsWith('mkdir') ? ['', ...p] : [p.at(-2) ?? '']).map(x => `in:${x}`)], t0, t1); // the second path is not recorded, and what is in a folder goes with it. mkdir can make each folder of its path
    } else if (io === 'child') {
      const own = `own:${sp.name}`; ask(sp, 'run', sp.name, ['fs', 'cmd', 'net'], own);
      if (!LOOKS.test(sp.name)) change(['cmd', own], t0, t1, recorded.has(+sp.attrs.pid));
      events.push({ t: t1, f: () => { if (sp.attrs.exit !== 0) bump(failed, own); } }); // a command that failed runs again for a reason
    } else if (io === 'db') {
      if (/^\s*(select|with|values|pragma[^=]*$)/i.test(sp.name) && !/\b(insert|update|delete)\b/i.test(sp.name)) ask(sp, 'send', sp.name.replace(/\s+/g, ' ').trim(), ['db', 'cmd', 'net']); else change(['db'], t0, t1);
    } else if (io === 'net' && !/^(GET|HEAD) /.test(sp.name)) change(['net'], t0, t1, true); // another program can do what it was asked for
  }
  if (!events.length) return { asks: 0, queries: 0, findings: [], hidden: 0, counts: new Map() };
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

  // One thing in one root.
  const mine = new Map<string, Ask[]>(), all = new Map<string, number>(), counts = new Map<string, number>();
  for (const x of asks) if (x.sp.root >= 0 && roots[x.sp.root]) {
    const k = `${x.sp.root}\n${x.key}\n${x.wake}`, l = mine.get(k), c = countKey(roots[x.sp.root].name, x.verb, x.what); if (l) l.push(x); else mine.set(k, [x]);
    bump(all, `${x.sp.root}\n${c}`, x.n); counts.set(c, Math.max(counts.get(c) ?? 0, all.get(`${x.sp.root}\n${c}`)!));
  }
  type Group = { name: string; verb: Verb; tier: 'one' | 'item' | 'each' | 'act'; line: ReturnType<typeof lineOf>; whats: Set<string>; per: Map<Id, Ask[][]> };
  const groups = new Map<string, Group>(), once = new Map<string, Ask[][]>();
  const add = (tier: Group['tier'], l: Ask[], line = lineIn(l)) => {
    const { sp, verb, what } = l[0], name = roots[sp.root].name, k = `again|${tier}|${verb}|${name}|${line.key}`;
    const x = groups.get(k) ?? groups.set(k, { name, verb, tier, line, whats: new Set(), per: new Map() }).get(k)!;
    x.whats.add(what); (x.per.get(sp.root) ?? x.per.set(sp.root, []).get(sp.root)!).push(l);
  };
  let hidden = 0;
  for (const all of mine.values()) {
    const verb = all[0].verb;
    // Commands that run side by side with one command line are workers.
    let end = -1; const row = verb !== 'run' ? all : all.filter(x => x.sp.t0 >= end && (end = x.sp.t1 < 0 ? Infinity : x.sp.t1, true)), l = row.filter(x => !x.dark), { root } = row[0].sp, least = verb === 'send' ? LEAST_QUERIES : LEAST;
    if (size(row) >= least && size(l) < least) hidden++;
    if (size(l) >= least) add(verb === 'send' ? 'item' : verb === 'run' && (!LOOKS.test(l[0].what) || OUTSIDE.test(l[0].what)) ? 'act' : 'one', l);
    // To look at a file or to list a folder is how a program finds out if an old answer still holds. So only these two, and not in a command.
    else if ((verb === 'read' || verb === 'run') && size(row) < LEAST && l.length === row.length && roots[root].kind !== 'command') { const k = `${roots[root].name}\n${pidOf(roots[root].first)}\n${row[0].key}`, o = once.get(k); if (o) o.push(row); else once.set(k, [row]); }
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
    const ex = cost[0], l = x.per.get(ex.root)!.reduce((a, b) => size(b) > size(a) ? b : a), whats = each ? x.whats : new Set(x.per.get(ex.root)!.map(l => l[0].what)), one = whats.size === 1, first = l[0].what, E = roots[ex.root].t1 < 0 ? 0 : roots[ex.root].t1 - roots[ex.root].t0, us = cost.reduce((s, c) => s + c.us, 0);
    const n = each ? [...x.per.values()].flat().reduce((s, l) => s + size(l), 0) - x.whats.size : cost.reduce((s, c) => s + c.n, 0), what = one ? mid(first) : `${whats.size.toLocaleString('en-US')} ${NOUNS[verb]}`;
    const changes = !each && x.per.get(ex.root)!.length > whats.size; // it changed in between, and was asked for many times after each change
    const title = act ? `Does ${name} need to run ${one ? what : `the same ${what}`} ${one ? '' : 'up to '}${times(ex.most)}${one ? '' : ' each'} in one request?` : each ? `Does ${name} need to ${verb} ${what} each time? ${count(cost.length, 'request')} did.`
      : verb === 'send' ? one ? `${name} sends one query ${times(ex.most)} in one request.` : `${name} sends ${what} up to ${times(ex.most)} each in one request.`
      : `${name} ${does(verb)} ${one ? what : `the same ${what}`} ${one ? '' : 'up to '}${times(ex.most)}${one ? '' : ' each'} in one request.`;
    const evidence = [{ text: `${verb === 'send' ? `The query is ${mid(l[0].what)}. ` : one ? '' : `One of them is ${mid(l[0].what)}. `}${line.text ? `The call is in ${line.text}.` : 'The line of the call is not known.'}`, root: ex.root, node: l[0].sp.node, t0: l[0].sp.t0, t1: l.at(-1)!.sp.t1, ...(line.frame >= 0 ? { frame: line.frame } : {}) }];
    if (!each) evidence.push({ text: `${name} #${ex.root} made ${count(ex.n, 'call')} after the first${cost.length > 1 ? `. ${count(cost.length, 'request')} made ${n.toLocaleString('en-US')} in all${x.whats.size > whats.size ? `, for ${x.whats.size.toLocaleString('en-US')} ${NOUNS[verb]}` : ''}` : ''}.`, root: ex.root, node: -1, t0: l[0].sp.t0, t1: l.at(-1)!.sp.t1 });
    out.push({
      id: '', key, kind: 'again', title, evidence, known: 'inferred', certain: { measured: 0, inferred: us, bound: 0 },
      how: verb === 'send' ? 'The recorder saw each call. It does not see the values of a query, so the answers can differ.' : `The recorder saw each call. No ${act ? 'recorded write or other command' : verb === 'run' ? 'recorded write' : 'recorded write or command'} came between them that could change the answer.`,
      saving: { us, worst: ex.us, verdict: 'bound', replayed: false, text: each ? `Up to ${ms(us)} over all requests, if an old answer is good enough.` : `${count(ex.n, 'call')} in this request. They were open for ${ms(ex.us)}${E ? ` of its ${ms(E)}` : ''}.` },
      limits: act && OUTSIDE.test(first) ? 'It asks for what other programs change. The recorder does not see that, so each answer can be new.' : act ? 'The recorder does not know this command. If it changes something, or gets other input each time, each run is needed.' : verb === 'send' ? 'A test on this machine makes a query look cheap. Over a network each one waits.' : `The recorder does not see a change by another program${verb === 'run' ? ', or what the command got as input' : ', or one through another name of the file'}. A call's time includes its wait for the loop.`,
      next: act ? 'If it only gives an answer, run it once in a request, and pass the result on.' : each ? `If it changes rarely, keep the result and ${verb} it again only when it changed.` : verb === 'send' ? 'Send one query for all the items.' : `${verb === 'look at' ? 'Look at' : verb[0].toUpperCase() + verb.slice(1)} ${one ? 'it' : 'each'} once ${changes ? 'after each change' : 'in a request'}, and pass the result on.`,
      roots: cost.map(c => c.root), exemplar: ex.root, at: [l[0].sp.t0, l.at(-1)!.sp.t1], minor: each || act, cost: cost.map(c => ({ root: c.root, us: c.us })), weight: 0, again: n, most: ex.most, name, verb, whats: [...x.whats],
    });
  }
  out.sort((a, b) => +a.minor - +b.minor || b.again - a.again || (a.key < b.key ? -1 : 1)).forEach((f, i) => f.id = `R${i + 1}`);
  return { asks: size(asks), queries: size(asks.filter(x => x.verb === 'send')), findings: out, hidden, counts };
}
