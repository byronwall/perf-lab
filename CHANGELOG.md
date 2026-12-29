# perfly

## 0.3.0

### Minor Changes

- 29caef1: `perfly why --url` explains a page that works in web workers.

  - Each worker is a thread with its functions, also one that the page stops. Messages link its work to the click that asked for it.
  - What caused what comes from Chrome's trace, for all kinds of async work, such as IndexedDB, `postTask` and dynamic imports. Before, only the calls that perfly patched had a cause.
  - One press of the button or of a key is one action, with all its events.
  - A new finding says when jobs are shared badly between the workers, and which job is the longest.
  - An action ends when the page and all workers are quiet. Before, perfly saw no work outside the page's own thread, and a click could read as a few milliseconds.
  - Names, files and lines come from source maps, also for a worker made from text.
  - `--do 'type CSS => TEXT'`, `press KEY`, `upload CSS => FILE` and `wait CSS` drive a whole flow, mixed with `--click`. `text=Save` finds an element by its words. A recording does not keep the text that was typed. A question of the page in a dialog gets a no, until `--do 'answer yes'`.
  - With `--show`, Ctrl-C keeps the recording, also while the page loads and on a page that never stops asking its server. Before, a terminal's Ctrl-C closed Chrome too, and the recording was lost.
  - When a loop that was already running does the work of a click, such as a loop of frames, that work counts for the click, and perfly says that it is a guess.

## 0.2.0

### Minor Changes

- d22cca0: `perfly why` prints its answer as soon as the program has ended.

  - A command that ends by itself takes no heap snapshot. Add `--heap` to see which variables keep memory. A server that you or perfly stops still has one, and so does `attach`; its lines come after the findings.
  - `why` and `attach` write no `page.html`. They print the command that makes it. `--page` or `--open` writes it at once.
  - A new recording into the same folder removes the page of the older one.

- d9087d1: `perfly compare` shows what two recordings measured, and no longer says faster or slower: the median and how it changed, an estimate of what the machine alone can move, the calls of each request, and how the requests came. It also lists what else was not the same, such as the command, the runtime and its flags, `NODE_OPTIONS`, the load and the answers. It does not say why a time changed. Requests that failed or did not end are counted and named. `--json` gives the same as JSON. A recording now holds the runtime with its flags and settings, but no value that can be a path or a secret, and how long a piece of work that makes objects takes. A Python recording with a sample that has no stack no longer stops every command. `perfly picture` draws a finding, or before and after, as PNG and SVG.
- dd88a8a: `perfly compare` says that a time changed only when it moved by more than a repeat of the same code can. It takes more recordings of each side: `perfly compare B1 B2 B3 -- A1 A2 A3`. With 3 or more of each, made in turn, it states a change when the two sides are farther apart than the recordings of one side are. In all other cases it shows the two medians with "needs more recordings" or "too close to tell". The summary starts with the calls that are not the same, for a count is exact. A command that ends with the same exit code on both sides, such as a linter that finds errors, now has its times. The Node recorder stores the exit code of a command. The text that the page copies for an agent now asks for 3 recordings of each side in turn, so that `compare` can answer.
- 7364b28: `perfly why` says where the CPU time is, in your code, in libraries and in Node: the call tree of the whole recording, cut to the rows that matter, with the place to start. The page opens on the same rows, and `explain --json` has them as `cpu`. The first finding of a command names that place, and no longer tells you to take a CPU profile. The work of perfly itself is measured and printed apart (Node only), so it is no longer counted as own code.
- 62f386b: `perfly why --native` records a native program on macOS: its stacks, and what each thread waits for. A wait whose cause is not certain says `[inferred]`. The program runs as it does without the recorder, also when it closes its descriptors, waits for a signal, forks, or is built for Intel.
- df07f57: `perfly slow DIR NAME` says why the slowest 5% of a kind are slow, and says so when no cause sets them apart. "Asked again" lists the files, commands and queries that one request asks for many times when the answer was the same: the file did not change on the disk, or the command had the same arguments, folder, environment and input. Statements of `node:sqlite` are recorded now, and so is each call of `fs` that changes a file.
- dd89963: A recording takes about a twelfth of the space. `perfly why` and `perfly attach` compress its files after the answer is printed, to `proc-*.json.gz`. Every command still reads the older, plain files, and `perfly pack DIR...` compresses those. An older perfly cannot read a compressed recording, and a script that reads `proc-*.json` by name must use `perfly explain DIR --json`.
- 30a79ba: `perfly why` and `perfly explain` say where the time of the whole recording is: the functions that run, and the lines that ask for files or start commands, with how many calls and if they run one after the other. `--json` has all of them as `whole`.

### Patch Changes

- e2a39cd: The page: Back and Forward show the recording that the address names. The text that "Copy for an agent" copies has commands that work from `npx perfly`: record again, then compare. A recording now keeps the options of `why` and `attach` and the folder they ran in, for that text, but not the values of `--drive` and `--url`. What changed shows no filters, a click on its rows leaves the color filter, and a reload stays where you turned it off.
- ed724fa: A command ends with its own last step. Before, the end could be a step that only perfly had asked for. Then perfly could not explain the time, and could say "Do not optimize" about the function that costs most.

  - perfly no longer says that a function saves nothing when it ran in time that the recording cannot explain.
  - The code of a command that never waits is on its path. Before, most of it was a queue behind its own code.
  - The page of a program with very long lines, such as a bundle, no longer takes a minute to write. A function with no name on a line of over 1,000 letters has no name in the page.
  - A recording made before this version keeps its old end. Record again to get the right one.

## 0.1.3

### Patch Changes

- 4e75577: A named job in a program run with `node -e` no longer loses the whole recording. A sample that holds only the recorder's own code no longer stops `perfly why` and `perfly explain` with "st is not iterable"; this happened in some Python recordings.

## 0.1.2

### Patch Changes

- c66e2e2: The page shows predictions again when you open it from disk in Chrome. Before, it said "This browser does not run the replay."

## 0.1.1

### Patch Changes

- e470634: The README says how to run perfly with `npx perfly`, without a clone.

## 0.1.0

The first public release.

- `perfly why` records a Node or Python program, or a page in Chrome, and says what each request, click or command waited for.
- `perfly attach` records a Node server that already runs.
- `perfly explain`, `root`, `compare` and `page` read a recording. `page` writes it as one HTML file.
- SDKs for JavaScript (`perfly/sdk`) and Python (`sdk/python/perfly.py`) name parts, jobs, locks and queues.
