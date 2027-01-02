/** One picture to show to others, 1200 by 630: before and after, or one finding. It is one SVG with its fonts inside, so it looks the same everywhere. */
import { bar } from '../bar.ts';
import { For, Show, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { CAUSE_TEXT, ms, type Cause } from '../../../src/engine/index.ts';
import { barsOf, endsNote, NOT_WHY, partOf, sayNow, sayPair, sayWas, timeOf, type Change, type Comparison } from '../../../src/compare.ts';
import type { Picture } from '../shape.ts';
import { count, many, noun, tidy } from '../data.ts';
import { colorOf, flipTheme, GROUP_OF, GROUP_TEXT, GROUPS, P, theme } from '../look.ts';
import { CAUSE_OF, doIt, saved, tenth, thenOf } from '../fix.ts';
import { AxisText, logScale, Spread } from '../dots.tsx';

const W = 1200, H = 630, L = 40, R = W - 40, SANS = '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif', MONO = '"IBM Plex Mono", ui-monospace, Menlo, monospace';
const pen = document.createElement('canvas').getContext('2d')!;
const width = (t: string, size: number, w = 400, mono?: boolean) => { pen.font = `${w} ${size}px ${mono ? MONO : SANS}`; return pen.measureText(t).width; };
const fit = (t: string, max: number, size: number, w = 400, mono?: boolean) => { if (width(t, size, w, mono) <= max) return t; while (t && width(`${t}…`, size, w, mono) > max) t = t.slice(0, -1); return `${t.trimEnd()}…`; };
function wrap(t: string, max: number, size: number, w: number, most: number): string[] {
  const out: string[] = []; let line = ''; for (const x of t.split(' ')) { const next = line ? `${line} ${x}` : x; if (line && width(next, size, w) > max) { out.push(line); line = x; } else line = next; } out.push(line);
  return out.length > most ? [...out.slice(0, most - 1), fit(out.slice(most - 1).join(' '), max, size, w)] : out.map(l => fit(l, max, size, w));
}
/** The largest size at which the text fits on one line. */
const sized = (t: string, max: number, size: number, least: number, w = 600) => { while (size > least && width(t, size, w) > max) size--; return size; };
const T = (p: { x: number; y: number; s: number; c?: string; w?: number; end?: boolean; mono?: boolean; children: JSX.Element }) => <text x={p.x} y={p.y} font-family={p.mono ? MONO : SANS} font-size={String(p.s)} font-weight={p.w ?? 400} fill={p.c ?? P().ink} text-anchor={p.end ? 'end' : undefined}>{p.children}</text>;
const Foot = (p: { d: Picture; more?: string }) => <><T x={L} y={H - 26} s={12} c={P().subtle}>{fit([p.d.product, p.d.machine, p.more].filter(Boolean).join(' · '), R - L - 220, 12)}</T><T x={R} y={H - 26} s={12} c={P().subtle} end mono>{p.d.link}</T></>;
const Top = (p: { left: string; right: string; color?: string }) => { const r = fit(p.right, 460, 13); return <><Show when={p.color}><rect x={L} y="36" width="10" height="10" rx="2" fill={p.color} /></Show><T x={L + (p.color ? 18 : 0)} y={46} s={14} c={P().muted}>{fit(p.left, R - L - 40 - width(r, 13), 14)}</T><T x={R} y={46} s={13} c={P().subtle} end>{r}</T></>; };

/* ---------- before and after ---------- */
function ChangeCard(p: { d: Extract<Picture, { of: 'change' }> }) {
  const c = p.d.result, t = c.title, x = c.changes.find(x => x.name === c.first);
  return <><Top left={c.titles[0] === c.titles[1] ? `Before and after: ${c.titles[0]}` : c.titles.join('  →  ')} right={p.d.date} />
    <T x={L} y={96} s={sized(t, R - L, 34, 22)} w={600}>{fit(t, R - L, sized(t, R - L, 34, 22), 600)}</T>
    <Show when={x}>{x => <Body x={x()} c={c} />}</Show><Foot d={p.d} /></>;
}
/** Two bars for each measure of the whole program. Each pair has a scale of its own, from 0. */
function Measures(p: { c: Comparison; y: number }) {
  const l = barsOf(p.c), w = (R - L - 32 * (l.length - 1)) / l.length, copies = p.c.used.find(u => u.key === 'copies');
  const sub = (k: string) => k === 'cpu' ? 'all processes and threads' : k === 'ram' ? 'all processes, with the recorder' : k === 'disk' ? copies ? `copies of files in it: ${sayWas(copies)} → ${sayNow(copies)}` : 'what the files hold alone' : 'start to end of the command';
  return <For each={l}>{(u, i) => { const x = L + i() * (w + 32), top = Math.max(1, ...u.v.map(v => v ?? 0)), room = w - 92, Row = (q: { i: 0 | 1 }) => { const v = u.v[q.i], y = p.y + 34 + q.i * 36, bw = v === null ? 0 : Math.max(2, v / top * room); return <><rect x={x} y={y} width={bw} height="26" rx="2" fill={q.i ? P().muted : P().busy} /><T x={x + bw + 8} y={y + 19} s={16} w={q.i ? 600 : 400} c={q.i ? P().ink : P().subtle}>{q.i ? sayNow(u) : sayWas(u)}</T></>; };
    return <><T x={x} y={p.y + 16} s={15} w={600}>{u.what[0].toUpperCase() + u.what.slice(1)}</T><Row i={0} /><Row i={1} /><T x={x} y={p.y + 128} s={12} c={P().subtle}>{fit(sub(u.key), w, 12)}</T></>; }}</For>;
}
function Body(p: { x: Change; c: Comparison }) {
  const x = p.x, c = p.c, was = x.ok[0] ? timeOf(x, 'p50', 0) : x.failed[0] ? 'failed' : x.open[0] ? 'no end' : 'not there', now = x.ok[1] ? timeOf(x, 'p50', 1) : x.failed[1] ? 'failed' : x.open[1] ? 'no end' : 'not there', x1 = L + width(was, 54, 600) + 22, x2 = x1 + 62, x3 = x2 + width(now, 54, 600) + 22;
  const side = [L, L + 70], PW = R - side[1], s = logScale([x], PW, 8, 90), py = 212, ph = 156, b0 = py + ph;
  const all = x.ran[0] === x.ran[1] ? many(x.ran[0], noun(1)).replace(/^1 /, 'one ') : `${count(x.ran[0])} → ${count(x.ran[1])} ${noun()}`, ends = endsNote(x), n = fit(ends ? `${all}, ${ends}` : `${Math.max(...x.ok) > 1 ? 'median of ' : ''}${all}`, R - x3, 14);
  // One time for each recording is no spread to draw, so the picture has what the whole program used. Else it is one line of text.
  const few = x.ok.every((n, i) => n <= c.recordings[i]) && barsOf(c).length > 1, whole = few ? '' : barsOf(c).filter(u => u.key !== 'time').map(sayPair).join(', ');
  const big = (k: Change['causes'][number]) => Math.max(k.was ?? 0, k.now ?? 0);
  const top = Math.max(1, ...x.mean.map(m => m ?? 0)), BW = 400, by0 = b0 + 76, parts = [...x.causes].sort((a, b) => GROUPS.indexOf(GROUP_OF[a.cause]) - GROUPS.indexOf(GROUP_OF[b.cause]) || big(b) - big(a));
  const Bar = (q: { i: 0 | 1; y: number }) => { let at = side[1]; const all = parts.map(k => { const w = ((q.i ? k.now : k.was) ?? 0) / top * BW, r = { x: at, w, c: k.cause }; at += w; return r; }); return <Show when={x.ok[q.i]}><For each={all.filter(r => r.w > 0.2)}>{r => <rect x={r.x} y={q.y} width={Math.max(0.6, r.w - (r.w > 3 ? 1 : 0))} height="18" fill={colorOf(r.c)} />}</For><T x={at + 8} y={q.y + 14} s={14} w={q.i ? 600 : 400} c={q.i ? P().ink : P().subtle}>{timeOf(x, 'mean', q.i)}</T></Show>; };
  const key = x.causes.filter(k => big(k) >= top * 0.03).slice(0, 4), RX = 680, RW = R - RX;
  // The page has all of it. Here is what the picture must not leave out: how far the machine goes, the calls, and that something else was not the same.
  const said = [x.machine ? `Machine alone: ${x.machine.map(ms).join(' to ')}, an estimate.` : c.pace ? '' : 'The machine was not measured.', x.calls.length ? `Calls seen for each ${noun(1)}: ${x.calls.map(sayPair).join(', ')}.` : '', c.differs.length ? `Also not the same: ${c.differs.map(d => d.what).join(', ')}.` : '', whole && `The whole program: ${whole}.`, ...c.more.map(m => `${m}.`)].filter(Boolean).map(t => wrap(t, RW, 13, 400, 2)).reduce((l, t) => l.length + t.length <= 6 ? [...l, ...t] : l, []);
  return <><T x={L} y={160} s={54} w={600} c={P().subtle}>{was}</T><path d={`M${x1} 142h34m-11 -10l11 10l-11 10`} fill="none" stroke={P().subtle} stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" />
    <T x={x2 - 10} y={160} s={54} w={600} >{now}</T><T x={x3} y={158} s={14} c={P().muted}>{n}</T>
    <Show when={!few} fallback={<Measures c={c} y={py} />}><T x={side[0]} y={py + ph / 2 - 26} s={14} c={P().subtle}>Before</T><T x={side[0]} y={py + ph / 2 + 36} s={14} w={600}>After</T>
    <g transform={`translate(${side[1]},${py})`}><Spread x={x} s={s} h={ph} least={7} r={8} /></g><g transform={`translate(${side[1]},${b0})`} font-family={SANS}><AxisText s={s} y={18} size={12} /></g>
    <Show when={x.machine}><rect x={R - width('where the machine alone would put the median, an estimate', 12) - 24} y={b0 + 26} width="16" height="10" rx="2" fill={P().band} /><T x={R} y={b0 + 35} s={12} c={P().subtle} end>where the machine alone would put the median, an estimate</T></Show></Show>
    <T x={L} y={by0 - 14} s={13} c={P().subtle}>{`Where ${Math.max(...x.ok) > 1 ? 'a mean ' : 'the '}${noun(1)} spends its time`}</T><T x={L} y={by0 + 14} s={14} c={P().subtle}>Before</T><T x={L} y={by0 + 38} s={14} w={600}>After</T><Bar i={0} y={by0} /><Bar i={1} y={by0 + 24} />
    <For each={key}>{(k, i) => { const kx = L + i() % 2 * 300, ky = by0 + 70 + Math.floor(i() / 2) * 21; return <><rect x={kx} y={ky - 9} width="9" height="9" rx="2" fill={colorOf(k.cause)} /><T x={kx + 16} y={ky} s={13} c={P().muted}>{`${CAUSE_TEXT[k.cause]} ${partOf(k.was)} → ${partOf(k.now)}`}</T></>; }}</For>
    <T x={RX} y={by0 - 14} s={13} c={P().subtle}>{fit(`${NOT_WHY}.`, RW, 13)}</T><For each={said}>{(t, i) => <T x={RX} y={by0 + 8 + i() * 19} s={13}>{t}</T>}</For></>;
}

/* ---------- one finding ---------- */
function FindingCard(p: { d: Extract<Picture, { of: 'finding' }> }) {
  const d = p.d, f = d.finding, cause = CAUSE_OF[f.kind], color = colorOf(cause), title = wrap(tidy(f.title), R - L, 28, 600, 2), y0 = 88 + (title.length - 1) * 35;
  const LW = 640, big = saved(f) || 'not known', y1 = y0 + 76, sum = f.certain.measured + f.certain.inferred + f.certain.bound || 1, e = d.example, then = e && f.saving.replayed && f.saving.worst > 0 ? e.us - f.saving.worst : undefined;
  let at = L; const sure = ([['measured', f.certain.measured, P().muted], ['inferred', f.certain.inferred, P().busy], ['at most', f.certain.bound, 'none']] as const).filter(s => s[1] > 0).map(([t, us, fill]) => { const r = { x: at, w: us / sum * LW, t, us, fill }; at += r.w; return r; });
  const y2 = y1 + 78, y3 = y2 + 78, bx = L + 48, bw = LW - 48 - 170, k = e ? bw / e.us : 0, proof = wrap(tidy((f.evidence.find(v => /samples|recorder saw/.test(v.text)) ?? f.evidence[0])?.text ?? ''), LW, 13, 400, 2);
  const RX = 740, RW = R - RX, PH = 236, lo = Math.log10(Math.max(50, Math.min(...d.spots.map(s => s[1])) * 0.8)), hi = Math.log10(Math.max(...d.spots.map(s => s[1]), 100) * 1.3), px = (t: number) => RX + 52 + t / d.end * (RW - 58), py = (us: number) => y1 + 14 + (1 - (Math.log10(Math.max(50, us)) - lo) / (hi - lo)) * (PH - 26), marks: number[] = [];
  for (let m = Math.ceil(lo); m <= hi; m++) marks.push(10 ** m);
  const step = [1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, 1e7, 3e7, 6e7, 3e8, 6e8, 3.6e9].find(s => d.end / s <= 5) ?? d.end, ticks = Array.from({ length: Math.floor(d.end / step) + 1 }, (_, i) => i * step), cy = H - 128, code = d.code;
  return <><Top color={color} left={GROUP_TEXT[GROUP_OF[cause]].split(':')[0]} right={[d.title, d.date].filter(Boolean).join(' · ')} />
    <For each={title}>{(t, i) => <T x={L} y={88 + i() * 35} s={28} w={600}>{t}</T>}</For><T x={L} y={y0 + 30} s={16} c={P().muted}>{fit(tidy(f.next), R - L, 16)}</T>
    <T x={L} y={y1} s={13} c={P().subtle}>{f.saving.replayed ? 'A replay of the recording says that a fix saves' : 'A fix saves'}</T><T x={L} y={y1 + 44} s={42} w={600}>{big}</T><T x={L + width(big, 42, 600) + 12} y={y1 + 44} s={15} c={P().muted}>{`over ${many(f.roots.length, noun(1))}, all added up${tenth(f) ? ', for each 10% off' : ''}`}</T>
    <T x={L} y={y2} s={13} c={P().subtle}>How the time is known</T><For each={sure}>{s => <rect x={s.x + (s.fill === 'none' ? 0.5 : 0)} y={y2 + 10} width={Math.max(2, s.w - 2)} height="10" rx="2" fill={s.fill} stroke={s.fill === 'none' ? P().faint : undefined} stroke-dasharray="3 2" />}</For><T x={L} y={y2 + 39} s={13} c={P().muted}>{sure.map(s => `${ms(s.us)} ${s.t}`).join(' · ')}</T>
    <Show when={e}>{e => <><T x={L} y={y3} s={13} c={P().subtle}>{fit(`The example: ${e().name} #${e().root}`, LW, 13)}</T><T x={L} y={y3 + 27} s={13}>Now</T><For each={bar(e().segs as [number, number, Cause][], k)}>{([a, b, c]) => <rect x={bx + a * k} y={y3 + 12} width={Math.max(0.6, (b - a) * k - ((b - a) * k > 3 ? 0.5 : 0))} height="21" fill={colorOf(c)} />}</For><T x={bx + bw + 10} y={y3 + 27} s={13} w={600}>{ms(e().us)}</T>
      <T x={L} y={y3 + 55} s={13}>Then</T><Show when={then !== undefined} fallback={<T x={bx} y={y3 + 55} s={13} c={P().muted}>{fit(tidy(f.saving.text), LW - 48, 13)}</T>}><rect x={bx} y={y3 + 40} width={Math.max(1, then! * k)} height="21" fill={P().wait} stroke={P().strong} /><rect x={bx + then! * k + 2} y={y3 + 40.5} width={Math.max(0, (e().us - then!) * k - 2)} height="20" fill="none" stroke={P().faint} stroke-dasharray="4 3" /><T x={bx + bw + 10} y={y3 + 55} s={13} w={600}>{`${thenOf(f, e().us, then!)}${f.saving.most ? '' : `, ${ms(f.saving.worst)} less`}`}</T></Show>
      <Show when={e().at[1] > e().at[0]}><rect x={bx + e().at[0] * k} y={y3 + 9} width={Math.max(2, (e().at[1] - e().at[0]) * k)} height="27" fill="none" stroke={P().accent} stroke-width="2" /></Show></>}</Show>
    <Show when={title.length < 2}><For each={proof}>{(t, i) => <T x={L} y={y3 + 86 + i() * 19} s={13} c={P().muted}>{t}</T>}</For></Show>
    <T x={RX} y={y1} s={13} c={P().subtle}>{`${count(f.roots.length)} of ${many(d.events, noun(1))} lost time to it`}</T><For each={marks}>{v => <><line x1={RX + 52} x2={R} y1={py(v)} y2={py(v)} stroke={P().grid} /><T x={RX + 44} y={py(v) + 4} s={11} c={P().subtle} end>{ms(v)}</T></>}</For>
    <For each={[...d.spots].sort((a, b) => a[2] - b[2])}>{([t, us, hot]) => <circle cx={px(t).toFixed(1)} cy={py(us).toFixed(1)} r={hot ? 2.6 : 2} fill={hot ? color : P().strong} opacity={hot ? 0.9 : 0.7} />}</For><For each={ticks}>{t => <T x={px(t)} y={y1 + 14 + PH} s={11} c={P().subtle} end={px(t) > R - 20}>{t >= 1e6 ? `${t / 1e6} s` : ms(t)}</T>}</For>
    <Show when={code} fallback={<T x={L} y={cy + 40} s={14} c={P().muted}>{fit(tidy(f.evidence[0]?.text ?? ''), R - L, 14)}</T>}>{c => <><rect x={L} y={cy} width={R - L} height="70" rx="6" fill={P().page} stroke={P().line} /><T x={L + 16} y={cy + 26} s={14} w={500} c={P().accent} mono>{fit(c().name, 640, 14, 500, true)}</T><T x={L + 28 + width(fit(c().name, 640, 14, 500, true), 14, 500, true)} y={cy + 26} s={13} c={P().subtle} mono>{fit(`${c().file}:${c().line}`, 400, 13, 400, true)}</T><T x={L + 16} y={cy + 52} s={13} mono>{fit(c().text || 'This file changed after the recording.', R - L - 32, 13, 400, true)}</T></>}</Show>
    <Foot d={d} more={`${f.id} of ${d.findings}${d.slow > 1.25 ? ` · machine busy ${d.slow.toFixed(1)}×: ${d.rough ? 'times are too long, and CPU shares are rough' : 'shares hold, but times are too long'}` : ''}`} /></>;
}

/** Draws in place of the page. The fonts come first: the text is measured to be wrapped. */
export async function drawPicture(d: Picture) {
  if (theme() !== d.theme) flipTheme();
  await Promise.all([400, 500, 600].map(w => document.fonts.load(`${w} 20px "Inter Variable"`)).concat([400, 500].map(w => document.fonts.load(`${w} 14px "IBM Plex Mono"`))));
  const fonts = [...document.styleSheets].flatMap(s => [...s.cssRules]).filter(r => r instanceof CSSFontFaceRule && (d.of === 'finding' || !/Mono/.test(r.cssText) || /weight: 400/.test(r.cssText))).map(r => r.cssText).join('\n');
  const app = document.getElementById('app')!; app.replaceChildren();
  render(() => <svg id="picture" {...{ xmlns: 'http://www.w3.org/2000/svg' }} width={W} height={H} viewBox={`0 0 ${W} ${H}`}><style>{fonts}</style><rect width={W} height={H} fill={P().panel} />{d.of === 'change' ? <ChangeCard d={d} /> : <FindingCard d={d} />}</svg>, app);
}
