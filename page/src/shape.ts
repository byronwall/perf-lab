import type { Recording } from '../../src/recording.ts';
import type { Finding } from '../../src/engine/index.ts';

export type Source = { from: number; lines: string[] };
/** What `src/page.ts` puts in the file. */
export type PageData = { rec: Recording; findings: Finding[]; /** By file: the lines around each place that something points to. */ sources: Record<string, Source[]>; dir: string; /** Files that are newer than the recording. */ changed: string[] };
