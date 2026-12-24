// Three branches together. The first takes N ms.
import { job, sleep } from './lib.mjs';
await job('fanout', () => Promise.all([sleep(+process.argv[2]), sleep(40), sleep(20)]));
