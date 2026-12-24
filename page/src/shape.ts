import type { Comparison } from '../../src/compare.ts';
import type { Recording } from '../../src/recording.ts';
import type { Finding, Pair } from '../../src/engine/index.ts';

export type Source = { from: number; lines: string[] };
/** What `src/page.ts` puts in the file. */
export type PageData = { rec: Recording; findings: Finding[]; /** By file: the lines around each place that something points to. */ sources: Record<string, Source[]>; /** By frame: what to call a function with no name. */ names: Record<number, string>; dir: string; /** Files that are newer than the recording. */ changed: string[];
  /** The first sentences of the page. */ story: { text: string; finding?: string }[];
  /** Two fixes that do not add up: what each saves alone, and both. */ pairs: Pair[];
  /** The first findings fixed one after the other: what all requests save up to each one. */ order: { id: string; total: number; sure: boolean }[];
  /** Only in a page with an earlier recording: what changed. A finding there has its whole cost as one number. */ compare?: { result: Comparison; before: string; after: string } };
