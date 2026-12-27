import { LISTS, unpack as rows, type Packed } from './pack.ts';
import type { PageData } from './shape.ts';
export async function unpack(bytes: Uint8Array<ArrayBuffer>): Promise<PageData> {
  const data: PageData = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  const rec = data.rec as unknown as Record<string, unknown>;
  for (const k in LISTS) rec[k] = rec[k] ? rows(rec[k] as Packed) : []; // the recording of the site is older than the list of the recorder's own work
  for (const f of data.findings) for (const c of f.change ?? []) if ('speed' in c && (c.k as unknown) === '\u221e') c.k = Infinity;
  return data;
}
