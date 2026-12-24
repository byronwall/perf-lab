import type { PageData } from './shape.ts';
export async function unpack(bytes: Uint8Array<ArrayBuffer>): Promise<PageData> {
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  const data: PageData = JSON.parse(text);
  for (const f of data.findings) for (const c of f.change ?? []) if ('speed' in c && (c.k as unknown) === '\u221e') c.k = Infinity;
  return data;
}
