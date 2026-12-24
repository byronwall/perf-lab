// One request: slowSort takes N ms, and other code takes 20 ms.
import { job, sleep } from './lib.mjs';
function slowSort(ms) {
  const end = performance.now() + ms; let list;
  do { list = Array.from({ length: 300 }, (_, i) => (i * 7919) % 1009); for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) if (list[j] < list[i]) [list[i], list[j]] = [list[j], list[i]]; } while (performance.now() < end);
  return list;
}
function render(ms) { const end = performance.now() + ms; let text; do { text = ''; for (let i = 0; i < 500; i++) text += i.toString(16); } while (performance.now() < end); return text; }
await job('report', async () => { await sleep(10); render(10); slowSort(+process.argv[2]); render(10); });
