// The job ends at the fifth tick of an interval of N ms.
import { job } from './lib.mjs';
await job('poll', () => new Promise(done => { let n = 0; const t = setInterval(() => { if (++n === 5) { clearInterval(t); done(); } }, +process.argv[2]); }));
