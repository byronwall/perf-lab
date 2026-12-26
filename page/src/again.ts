/** The last lines of the text for an agent: how to record again, and how to compare the two recordings. */
import type { Recording } from '../../src/recording.ts';

/** One word of a shell command. */
export const quote = (w: string) => /^[\w@%+:,./-][\w@%+=:,./-]*$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`;

/** A recording does not keep these values. Until a person puts one in, a shell refuses the whole command. */
const LOST: Record<string, string> = { '--drive': '"${PUT_THE_DRIVE_COMMAND_HERE:?}"', '--url': '"${PUT_THE_URL_HERE:?}"' };

export function checkIt({ meta, roots }: Pick<Recording, 'meta' | 'roots'>, dir: string): string[] {
  const next = `${dir}-after`, was = meta.again;
  const compare = ['Then compare the two recordings:', `  npx perfly compare ${quote(dir)} ${quote(next)}`];
  if (!was) return [`After the change, record again the way you did before, and add --out ${quote(next)} to perfly why. This recording does not keep its options.`, ...compare];
  const [verb, ...rest] = was.args, dash = rest.indexOf('--'), mine = dash < 0 ? rest : rest.slice(0, dash);
  const has = (o: string) => mine.some(a => a === o || a.startsWith(`${o}=`));
  const note: string[] = [], lost = mine.filter(a => a in LOST);
  const words = [quote(verb), '--out', quote(next), ...rest.flatMap((a, i) => i < mine.length && a in LOST ? [a, LOST[a]] : [quote(a)])];
  if (verb === 'attach') {
    note.push('Start the server again with the change first.');
    const pid = mine.find((a, i) => /^\d+$/.test(a) && !/^--(seconds|title|drive)$/.test(mine[i - 1] ?? ''));
    if (pid) note.push(`It gets a new process id: put that in place of ${pid}.`);
    if (!has('--drive')) note.push('Use the server the same way while it records.');
  } else if (has('--show')) note.push('Use the page the same way: a person must do the clicks.');
  else if (!has('--drive') && !has('--seconds') && !has('--url') && roots.some(r => r.kind !== 'command')) note.push('If this is a server, use it the same way, then press Ctrl-C.');
  if (lost.length) note.push(`perfly did not save the value of ${lost.join(' or ')}. Put the value used before, in quotes, in place of each ${lost.map(a => LOST[a]).join(' and ')}. If you do not know it, ask the person.`);
  return ['After the change, record again, with the same environment variables.', ...note,
    `  cd ${quote(was.cwd)} && npx perfly ${words.join(' ')}`, ...compare];
}
