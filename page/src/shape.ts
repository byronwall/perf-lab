import type { Comparison } from '../../src/compare.ts';
import type { DiskUse } from '../../src/disk.ts';
import type { Recording } from '../../src/recording.ts';
import type { Cause, Finding } from '../../src/engine/index.ts';

export type Source = { from: number; lines: string[] };
/** What `src/page.ts` puts in the file. */
export type PageData = { rec: Recording; findings: Finding[]; /** By file: the lines around each place that something points to. */ sources: Record<string, Source[]>; /** By frame: what to call a function with no name. */ names: Record<number, string>; /** Unsampled async site to sampled callback. */ callbacks?: Record<number, number>; dir: string; /** The disk that the command took: the sums, without each change. */ disk?: DiskUse; /** Files that are newer than the recording. */ changed: string[];
  /** Only in a page with an earlier recording: what changed. */ compare?: { result: Comparison; before: string; after: string } };

/** What `src/picture.ts` puts in the file in place of a recording: all that one picture shows. */
export type Picture = { theme: 'light' | 'dark'; product: string; date: string; machine: string; /** Where the page shows the same. */ link: string } & (
  { of: 'change'; result: Comparison } |
  { of: 'finding'; title: string; command: string; finding: Finding; findings: number; slow: number; /** The recording has Python, whose CPU shares are rough on a busy machine. */ rough?: boolean; end: number; events: number;
    /** One event for each spot of the picture: start, length, and 1 when it lost time to the finding. */ spots: [number, number, 0 | 1][];
    example?: { name: string; root: number; us: number; at: [number, number]; segs: [number, number, Cause][] }; code?: { name: string; file: string; line: number; text: string } });
