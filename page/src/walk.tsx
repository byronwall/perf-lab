/** Words and parts for Python, where the variables of a process come from a walk of its modules and not from a heap snapshot. A size is
 *  what `sys.getsizeof` says, so nothing here says that it is all the memory, or what goes when a variable lets go. */
import { Show } from 'solid-js';
import { count, data, ms, pct } from './data.ts';
import { atEnd, size, type Holder, type Keeps } from '../../src/memory.ts';
import { Head } from './ui.tsx';
import { mem, Tag } from './memory.tsx';
import { countedAgent } from './counted.tsx';

const walkOf = (pid: number) => data.rec.kept.find(k => k.pid === pid)?.walk;
export const isWalk = (v: Holder) => !!walkOf(v.pid);
// By process: a Node process with no variable of its own still has its heap in the total.
export const allWalk = (k: Keeps) => k.pids.every(walkOf);
export const someWalk = (k: Keeps) => k.pids.some(walkOf);
export const cutShort = () => data.rec.kept.some(k => k.walk?.cut);
export const knownHow = () => cutShort() ? 'measured' as const : 'exact' as const;

const NOT_IN = 'Data that only a local variable, a closure or a C extension keeps is not in it.';
/** What a size leaves out in small. */
const TABLES = 'The table that holds the attributes of an object is often not counted.';
export const WHY_WALK = `Counted object by object with sys.getsizeof, from the module variables and class attributes of your files, at the end. It is not RAM. ${NOT_IN} ${TABLES}`;
export const WHY_CUT = 'The walk stopped at its time limit, before it reached all the data. What it did not reach is not counted: a size or a count can be too low, and a variable can be missing.';
export const why = () => cutShort() ? WHY_CUT : WHY_WALK;
/** For the tag of the snapshot, when no process has a snapshot of its heap. */
export const onlyWalk = () => data.rec.kept.length > 0 && data.rec.kept.every(k => k.walk);

/** How many entries it had at a time, when that was read by then. */
const entriesAt = (v: Holder, t: number) => v.lengths?.findLast(p => p[0] <= t)?.[1];
function grew(v: Holder) {
  const half = entriesAt(v, v.end / 2), end = v.lengths?.at(-1)![1];
  return half !== undefined && end! > half ? `${v.name} had ${count(half)} entries at half time and ${count(end!)} at the end.` : '';
}

const FORKED = 'Forked processes share data: each of them counts all of it.';
const unread = () => { const n = data.rec.meta.unread ?? 0; return n ? ` ${n === 1 ? 'A child process' : `${count(n)} child processes`} ended without a reading of ${n === 1 ? 'its' : 'their'} variables.` : ''; };

/** The verdict of the list: what the variables hold, and beside it the RAM, which is measured on its own. */
export function WalkVerdict(p: { k: Keeps }) {
  const k = p.k, ram = [...new Map(k.variables.map(v => [v.pid, v.end]))].reduce((s, [pid, end]) => s + mem().ramAt(end, pid), 0), much = `${cutShort() ? 'at least ' : ''}${size(k.total)}`;
  return <div class="verdict"><h1>{k.ended ? k.n > 1 ? `Module variables of ${k.n} processes held ${much}, each at its own end` : `Module variables held ${much} when it ended` : k.n > 1 ? `Module variables of ${k.n} processes hold ${much}` : `Module variables hold ${much}`}</h1>
    <p class="sub">{ram ? k.n > 1 ? `At their ends, their RAM added up to ${size(ram)}, with the recorder. ` : `RAM was ${size(ram)} then, with the recorder. ` : ''}{NOT_IN}{k.n > 1 ? ` ${FORKED}` : ''}{unread()} {grew(k.variables[0])}{cutShort() ? ` ${WHY_CUT}` : ''}</p></div>;
}

/** The length of a list, dict, set or deque: a step for each change. */
export function Lengths(p: { v: Holder }) {
  const l = p.v.lengths ?? [];
  if (l.length < 2 || l.every(x => x[1] === l[0][1])) return null;
  const t0 = l[0][0], wide = l.at(-1)![0] - t0 || 1, top = Math.max(...l.map(x => x[1]));
  const at = (t: number) => ((t - t0) / wide * 100).toFixed(2), y = (n: number) => (39 - n / top * 38).toFixed(2);
  const line = l.map(([t, n], i) => i ? `H${at(t)}V${y(n)}` : `M0 ${y(n)}`).join('');
  return <><div class="head"><h2>Its length over time</h2><Tag k="measured" why="Its number of entries, read about each 50 ms while the program ran. A change between two readings is not seen." /></div>
    <svg width="100%" height="56" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label={`From ${count(l[0][1])} to ${count(l.at(-1)![1])} entries, at most ${count(top)}`}>
      <path d={`${line}V40H0Z`} fill="var(--c-memory)" fill-opacity=".3" /><path d={line} fill="none" stroke="var(--c-memory)" stroke-width="1.5" vector-effect="non-scaling-stroke" /></svg>
    <div class="line sub"><span class="num">{count(l[0][1])} at {ms(t0)}</span><span class="grow" /><span class="num">{count(l.at(-1)![1])} at {atEnd(data.rec, p.v.end) ? 'the end' : ms(l.at(-1)![0])}</span></div></>;
}

/** `says`: what the variable is. `inside`: its kinds in words. */
export const walkAgentText = (v: Holder, k: Keeps, says: string, inside: string) => [`\`${v.name}\` in ${v.file}${v.line ? `:${v.line}` : ''} held ${size(v.bytes)} at the end of a recording of \`${data.rec.meta.command}\`: ${pct(v.bytes / k.total)} of the ${size(k.total)} that the module variables of the program reach. A size is what sys.getsizeof says. It is not RAM. ${NOT_IN} ${TABLES}${k.n > 1 ? ` ${FORKED}` : ''}${cutShort() ? ` ${WHY_CUT}` : ''}`,
  '', says, ...v.also.map(a => `- ${a.name} in ${a.file}${a.line ? `:${a.line}` : ''} also reaches ${size(a.bytes)} of the same data`), inside,
  ...(v.lengths && grew(v) ? [grew(v)] : []), ...countedAgent(v), ...(v.adds.length ? [`Lines that put something in it: ${v.adds.join(', ')}.`] : []),
  '', 'Say if it must keep all of this. If not, give it a limit, or let go of what is not used.', 'After the change, record again and compare:', `  node src/cli.ts explain ${data.dir}`].join('\n');
