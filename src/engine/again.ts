/** The same file, folder, command or query, asked for many times. It reads the recorded calls and no ledger, and changes no other finding.
 *  The recording does not hold the answers. That an answer was the same is inferred: nothing recorded in between could change it. */
import type { Id, Span, Us } from '../recording.ts';
import { frameKey, frameText, runHolding, site, where, type Graph } from './graph.ts';
import { ms, type Finding } from './findings.ts';

/** `id` is R1, R2, ...: a list of its own, ranked by the number of calls, which do not compare with milliseconds.
 *  `minor`: each request asks once, so it is waste only if an old answer is good enough, or the call is a command that can have changed
 *  something each time. The title is a question. */
export type Again = Omit<Finding, 'kind'> & { kind: 'again'; /** Calls after the first, over all affected roots. */ again: number; /** The most calls for one thing in one root. */ most: number };
export type Asked = { /** Reads, listings, commands and queries that were looked at. */ asks: number; /** How many of them are queries. */ queries: number; findings: Again[] };

const READ: Record<string, string> = { readFile: 'read', readFileSync: 'read', readdir: 'list', readdirSync: 'list', stat: 'look at', access: 'look at' };
/** Commands that change nothing. After any other command, a file can be different. */
const LOOKS = /^(\S*\/)?(git (--version|rev-parse|status|log|show|diff|ls-files|ls-tree|cat-file|merge-base|for-each-ref|branch --show-current|config --get)\b|(ps|ls|which|uname) |gh (pr|issue|run|repo) (view|list|status)\b)/;
const LEAST = 3, LEAST_QUERIES = 8, LEAST_ROOTS = 10, POLL = 50_000;
type Verb = 'read' | 'list' | 'look at' | 'run' | 'send';
type Ask = { sp: Span; verb: Verb; what: string; key: string };

const last = (p: string) => p.split('/').pop()!, dir = (p: string) => p.split('/').at(-2) ?? '';
const mid = (t: string) => t.length <= 120 ? t : `${t.slice(0, 70)} … ${t.slice(-45)}`;
const times = (n: number) => n === 2 ? 'twice' : `${n.toLocaleString('en-US')} times`;
const count = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
const does = (v: Verb) => v === 'look at' ? 'looks at' : `${v}s`;
const NOUN: Record<Verb, string> = { read: 'file', list: 'folder', 'look at': 'file', run: 'command', send: 'query' };
const NOUNS: Record<Verb, string> = { read: 'files', list: 'folders', 'look at': 'files', run: 'commands', send: 'queries' };

export function again(g: Graph): Asked {
  const { roots, spans, nodes, runs, samples, stacks } = g.rec, pidOf = (n: Id) => n >= 0 && g.nrAt[n] < g.nrAt[n + 1] ? g.rec.threads[runs[g.nr[g.nrAt[n]]].thread].pid : -1;
  // What can change an answer, in the order of time. Two processes can name one file differently, so a write counts for each path with the same last part.
  type Event = { t: Us; f: () => void };
  const events: Event[] = [], wrote = new Map<string, number>(), asks: Ask[] = [], failed = new Map<string, number>(), own = new Map<string, number>(), woke = new Map<Id, number>();
  let any = 0, writes = 0, watch = 0, ran = 0;
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (const sp of spans) {
    const io = sp.attrs?.io, open = sp.t1 < 0 ? Infinity : sp.t1;
    if (io === 'fs') {
      const at = sp.name.indexOf(' '), op = sp.name.slice(0, at), path = sp.name.slice(at + 1);
      if (READ[op]) { if (!/^\/(dev|proc)\//.test(path)) events.push({ t: sp.t0, f: () => {
        const verb = READ[op] as Verb, v = (wrote.get(last(path)) ?? 0) + (wrote.get(`in ${last(path)}`) ?? 0) + (verb === 'list' ? wrote.get('in ') ?? 0 : 0); // a write to a path with no folder is in the current one, whatever its name is
        asks.push({ sp, verb, what: path, key: `${verb}\n${path}\n${v}.${any}.${woke.get(sp.root) ?? 0}.${watch}` });
      } }); continue; }
      if (op === 'open') continue; // it can be for a read: the recorder does not say
      // The second path of a move or a copy is not recorded, and what is in a folder goes with the folder.
      const f = () => { writes++; if (/^(rename|copyFile|rm)$/.test(op)) any++; else { bump(wrote, last(path)); bump(wrote, `in ${dir(path)}`); } };
      events.push({ t: sp.t0, f }, { t: open, f }); // a read during a write can have the old text or the new one
    } else if (io === 'child') {
      const looks = LOOKS.test(sp.name), change = () => { any++; ran++; bump(own, sp.name); };
      events.push({ t: sp.t0, f: () => { asks.push({ sp, verb: 'run', what: sp.name, key: `run\n${sp.name}\n${writes}.${ran - (own.get(sp.name) ?? 0)}.${failed.get(sp.name) ?? 0}.${woke.get(sp.root) ?? 0}.${watch}` }); if (!looks) change(); } });
      events.push({ t: open, f: () => { if (!looks) change(); if (sp.attrs.exit !== 0) bump(failed, sp.name); } }); // a command that failed runs again for a reason
    } else if (io === 'db' && /^\s*(select|with|pragma|values)\b/i.test(sp.name) && !/\b(insert|update|delete)\b/i.test(sp.name))
      events.push({ t: sp.t0, f: () => asks.push({ sp, verb: 'send', what: sp.name.replace(/\s+/g, ' ').trim(), key: `send\n${sp.name}` }) });
  }
  if (!events.length) return { asks: 0, queries: 0, findings: [] };
  // Code that waits a while and asks again, or asks when the system says that something changed, wants a new answer.
  nodes.forEach((nd, n) => {
    if (nd.kind === 'timer' ? nd.delay < POLL && nd.delay >= 0 : !/^(FSEVENT|STATWATCHER)/.test(nd.type)) return;
    for (let k = g.nrAt[n]; k < g.nrAt[n + 1]; k++) events.push({ t: runs[g.nr[k]].t0, f: nd.kind === 'timer' ? () => woke.set(nd.root, (woke.get(nd.root) ?? 0) + 1) : () => watch++ });
  });
  events.sort((a, b) => a.t - b.t); for (const e of events) e.f();

  /** The line that asked, from the first of the calls that has one. */
  const lineIn = (l: Ask[]) => { let x = lineOf(l[0].sp); for (let i = 1; x.frame < 0 && i < Math.min(l.length, 20); i++) { const y = lineOf(l[i].sp); if (y.frame >= 0) x = y; } return x; };
  /** The step that the call made has it; for a call that does not give the loop back, a sample can. Else the place where the code that runs was made. */
  const lineOf = (sp: Span): { frame: Id; text: string; key: string } => {
    const made = (f: Id) => ({ frame: f, text: frameText(g.rec, f), key: frameKey(g.rec, f) });
    for (let lo = g.rnAt[sp.root], hi = g.rnAt[sp.root + 1]; lo < hi; lo++) { const nd = nodes[g.rn[lo]]; if (nd.kind === 'io' && nd.creator === sp.node && nd.init >= sp.t0 && nd.init <= sp.t1) { const f = site(g.rec, nd.stack); if (f >= 0) return made(f); break; } }
    const r = runHolding(g, sp.node, sp.t0);
    if (r >= 0 && sp.t1 <= runs[r].t1) {
      const th = runs[r].thread; let lo = 0, hi = samples.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].thread < th || (samples[m].thread === th && samples[m].t <= sp.t0)) lo = m + 1; else hi = m; }
      for (; samples[lo]?.thread === th && samples[lo].t - samples[lo].us < sp.t1; lo++) { const s = samples[lo], f = site(g.rec, s.stack); if (f >= 0 && /Sync$|^(all|get|run)$/.test(g.rec.frames[stacks[s.stack].at(-1)!].name)) return made(f); }
    }
    const text = where(g, sp.node); return { frame: -1, text: text && `code that began at ${text}`, key: text.replace(/:\d+\)/, ')') };
  };

  // One thing in one root.
  const mine = new Map<string, Ask[]>();
  for (const x of asks) if (x.sp.root >= 0 && roots[x.sp.root]) { const k = `${x.sp.root}\n${x.key}`, l = mine.get(k); if (l) l.push(x); else mine.set(k, [x]); }
  type Group = { name: string; verb: Verb; tier: 'one' | 'item' | 'each' | 'act'; line: ReturnType<typeof lineOf>; whats: Set<string>; per: Map<Id, Ask[][]> };
  const groups = new Map<string, Group>(), once = new Map<string, Ask[][]>();
  const add = (tier: Group['tier'], l: Ask[], line = lineIn(l)) => {
    const { sp, verb, what } = l[0], name = roots[sp.root].name, k = `again|${tier}|${verb}|${name}|${line.key}`;
    const x = groups.get(k) ?? groups.set(k, { name, verb, tier, line, whats: new Set(), per: new Map() }).get(k)!;
    x.whats.add(what); (x.per.get(sp.root) ?? x.per.set(sp.root, []).get(sp.root)!).push(l);
  };
  for (const all of mine.values()) {
    const verb = all[0].verb;
    // Commands that run side by side with one command line are workers.
    let end = -1; const l = verb !== 'run' ? all : all.filter(x => x.sp.t0 >= end && (end = x.sp.t1 < 0 ? Infinity : x.sp.t1, true));
    if (l.length >= (verb === 'send' ? LEAST_QUERIES : LEAST)) add(verb === 'send' ? 'item' : verb === 'run' && !LOOKS.test(l[0].what) ? 'act' : 'one', l);
    // To look at a file or to list a folder is how a program finds out if an old answer still holds. So only these two, and not in a command.
    else if ((verb === 'read' || verb === 'run') && roots[l[0].sp.root].kind !== 'command') { const k = `${roots[l[0].sp.root].name}\n${pidOf(roots[l[0].sp.root].first)}\n${l[0].key.replace(/\.\d+\.\d+$/, '')}`, o = once.get(k); if (o) o.push(l); else once.set(k, [l]); }
  }
  for (const l of once.values()) if (l.length >= LEAST_ROOTS) { const line = lineIn(l.flat()); for (const x of l) add('each', x, line); }

  const out: Again[] = [];
  for (const [key, x] of groups) {
    const each = x.tier === 'each', act = x.tier === 'act', { verb, name, line } = x, one = x.whats.size === 1, first = [...x.whats][0];
    /** The time in which one of the calls after the first was open. Calls at one time count once. */
    const cost = [...x.per].map(([root, ls]) => {
      const iv = ls.flatMap(l => (each ? l : l.slice(1)).map(a => [a.sp.t0, Math.min(a.sp.t1 < 0 ? Infinity : a.sp.t1, roots[root].t1 < 0 ? g.rec.meta.end : roots[root].t1)])).sort((a, b) => a[0] - b[0]);
      let us = 0, to = -Infinity; for (const [a, b] of iv) { us += Math.max(0, b - Math.max(a, to)); to = Math.max(to, b); }
      return { root, us, n: ls.reduce((s, l) => s + l.length - 1, 0), most: Math.max(...ls.map(l => l.length)) };
    }).sort((a, b) => b.n - a.n || b.us - a.us);
    const ex = cost[0], l = x.per.get(ex.root)!.reduce((a, b) => b.length > a.length ? b : a), E = roots[ex.root].t1 < 0 ? 0 : roots[ex.root].t1 - roots[ex.root].t0, us = cost.reduce((s, c) => s + c.us, 0);
    const n = each ? [...x.per.values()].flat().reduce((s, l) => s + l.length, 0) - x.whats.size : cost.reduce((s, c) => s + c.n, 0), what = one ? mid(first) : `${x.whats.size.toLocaleString('en-US')} ${NOUNS[verb]}`;
    const title = act ? `Does ${name} need to run ${one ? what : `the same ${what}`} ${one ? '' : 'up to '}${times(ex.most)}${one ? '' : ' each'} in one request?` : each ? `Does ${name} need to ${verb} ${what} each time? ${count(cost.length, 'request')} did.`
      : verb === 'send' ? one ? `${name} sends one query ${times(ex.most)} in one request.` : `${name} sends ${what} up to ${times(ex.most)} each in one request.`
      : `${name} ${does(verb)} ${one ? what : `the same ${what}`} ${one ? '' : 'up to '}${times(ex.most)}${one ? '' : ' each'} in one request.`;
    const evidence = [{ text: `${verb === 'send' ? `The query is ${mid(l[0].what)}. ` : one ? '' : `One of them is ${mid(l[0].what)}. `}${line.text ? `The call is in ${line.text}.` : 'The line of the call is not known.'}`, root: ex.root, node: l[0].sp.node, t0: l[0].sp.t0, t1: l.at(-1)!.sp.t1, ...(line.frame >= 0 ? { frame: line.frame } : {}) }];
    if (!each) evidence.push({ text: `${name} #${ex.root} made ${count(ex.n, 'call')} after the first${cost.length > 1 ? `. ${count(cost.length, 'request')} made ${n.toLocaleString('en-US')} in all` : ''}.`, root: ex.root, node: -1, t0: l[0].sp.t0, t1: l.at(-1)!.sp.t1 });
    out.push({
      id: '', key, kind: 'again', title, evidence, known: 'inferred', certain: { measured: 0, inferred: us, bound: 0 },
      how: verb === 'send' ? 'The recorder saw each call. It does not see the values of a query, so the answers can differ.' : `The recorder saw each call. No ${act ? 'recorded write or other command' : verb === 'run' ? 'recorded write' : 'recorded write or command'} came between them that could change the answer.`,
      saving: { us, worst: ex.us, verdict: 'bound', replayed: false, text: each ? `Up to ${ms(us)} over all requests, if an old answer is good enough.` : `${count(ex.n, 'call')} in this request. They were open for ${ms(ex.us)}${E ? ` of its ${ms(E)}` : ''}.` },
      limits: act ? 'The recorder does not know this command. If it changes something, or gets other input each time, each run is needed.' : verb === 'send' ? 'A test on this machine makes a query look cheap. Over a network each one waits.' : `The recorder does not see a change by another program${verb === 'run' ? ', or what the command got as input' : ' or through an open file'}. A call's time includes its wait for the loop.`,
      next: act ? 'If it only gives an answer, run it once in a request, and pass the result on.' : each ? `If it changes rarely, keep the result and ${verb} it again only when it changed.` : verb === 'send' ? 'Send one query for all the items.' : `${verb === 'look at' ? 'Look at' : verb[0].toUpperCase() + verb.slice(1)} ${one ? 'it' : 'each'} once in a request, and pass the result on.`,
      roots: cost.map(c => c.root), exemplar: ex.root, at: [l[0].sp.t0, l.at(-1)!.sp.t1], minor: each || act, cost: cost.map(c => ({ root: c.root, us: c.us })), weight: 0, again: n, most: ex.most,
    });
  }
  out.sort((a, b) => +a.minor - +b.minor || b.again - a.again || (a.key < b.key ? -1 : 1)).forEach((f, i) => f.id = `R${i + 1}`);
  return { asks: asks.length, queries: asks.filter(x => x.verb === 'send').length, findings: out };
}
