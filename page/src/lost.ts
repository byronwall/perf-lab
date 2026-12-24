import type { Outcome } from '../../src/engine/index.ts';
/** The replay lost this request: even with no change it does not give back its time, and now nothing is left of it, or it cannot be replayed. That is no saving. */
export const lost = (o: Outcome) => o.verdict === 'invalid' || (o.verdict === 'bound' && o.now < o.was * 0.02 && o.why.startsWith('The unchanged replay'));
