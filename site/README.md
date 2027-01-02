# The landing page

`pnpm site` builds the page of the tool and then `site/dist`. No number in the text is typed by hand: `build.ts` runs the engine on the recording, reads the measured results and asks the command for its help.

| To change | Run | Time |
|---|---|---|
| The demo recording, `demo/shop.txt` | `node site/record.ts`, on a quiet Mac. "Machine busy" on the page means: do it again | 20 s |
| The pictures, `images/` | `pnpm site`, `node site/shoot.ts --images`, `node site/build.ts` | 15 s |
| The proof, `data/proof.txt` | `pnpm proof`, then `node proof/run.ts --held`, and paste both tables. A row with FAIL stops the build | 40 s |
| The cores and the disk of a command, `data/command.txt` | `pnpm build`, `node src/cli.ts why --no-heap -- python3 patients/children.py` and the same with `patients/disk.py SHELF WORK`, and paste lines of both. The build does not check them | 10 s |
| The Planboard numbers | `data/planboard.json` | |

`node site/shoot.ts` checks the built page: seven sizes and themes, the steps with the keyboard, no movement, and every link. It leaves pictures in `tmp/site-look`.

Record the demo again when the page of the tool needs data that the recording does not have.
