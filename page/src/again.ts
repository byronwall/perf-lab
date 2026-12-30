/** The last lines of the text for an agent: how to record again, and how to compare. This recording is the first one without the change. `compare` tells a time only from three
 *  of each side made in turn, so five more follow. */
import { quote, type Recording } from '../../src/recording.ts';

/** A recording does not keep these values. Until a person puts one in, a shell refuses the whole command. */
const LOST: Record<string, string> = { '--drive': '"${PUT_THE_DRIVE_COMMAND_HERE:?}"', '--url': '"${PUT_THE_URL_HERE:?}"' };

export function checkIt({ meta, roots }: Pick<Recording, 'meta' | 'roots'>, dir: string): string[] {
  const was = meta.again, steps = [['With', 'after-1'], ['Without', 'before-2'], ['With', 'after-2'], ['Without', 'before-3'], ['With', 'after-3']].map(([how, name]) => ({ how, out: quote(`${dir}-${name}`) })), of = (how: string) => steps.filter(x => x.how === how).map(x => x.out).join(' ');
  const why = 'One recording of each side cannot tell a faster program from a repeat of the same code. So make 5 more, in this order. Take the change out and put it back between them.';
  const compare = ['Then compare the 3 without the change and the 3 with it:', `  npx perfly compare ${quote(dir)} ${of('Without')} -- ${of('With')}`, `The number of calls is exact. If only that matters, stop after the first recording and use: npx perfly compare ${quote(dir)} ${steps[0].out}`];
  if (!was) return ['After the change, record again the way you did before. This recording does not keep its options.', why, ...steps.map(x => `${x.how} the change: add --out ${x.out} to perfly why.`), ...compare];
  const [verb, ...rest] = was.args, dash = rest.indexOf('--'), mine = dash < 0 ? rest : rest.slice(0, dash);
  const has = (o: string) => mine.some(a => a === o || a.startsWith(`${o}=`));
  const note: string[] = [], lost = mine.filter(a => a in LOST);
  const words = (out: string) => [quote(verb), '--out', out, ...rest.flatMap((a, i) => i < mine.length && a in LOST ? [a, LOST[a]] : [quote(a)])];
  if (verb === 'attach') {
    note.push('Start the server again before each recording, with the code of that step.');
    const pid = mine.find((a, i) => /^\d+$/.test(a) && !/^--(seconds|title|drive)$/.test(mine[i - 1] ?? ''));
    if (pid) note.push(`It gets a new process id: put that in place of ${pid} each time.`);
    if (!has('--drive')) note.push('Use the server the same way while it records.');
  } else if (has('--show')) note.push('Use the page the same way: a person must do the clicks.');
  else if (!has('--drive') && !has('--seconds') && !has('--url') && roots.some(r => r.kind !== 'command')) note.push('If this is a server, use it the same way, then press Ctrl-C.');
  if (mine.some(a => a.endsWith('=> PUT_THE_TEXT_HERE'))) note.push('perfly did not save the text that was typed in the page. Put it in place of PUT_THE_TEXT_HERE.');
  if (lost.length) note.push(`perfly did not save the value of ${lost.join(' or ')}. Put the value used before, in quotes, in place of each ${lost.map(a => LOST[a]).join(' and ')}. If you do not know it, ask the person.`);
  return ['After the change, record again, with the same environment variables.', why, ...note,
    ...steps.flatMap(x => [`${x.how} the change:`, `  cd ${quote(was.cwd)} && npx perfly ${words(x.out).join(' ')}`]), ...compare];
}
