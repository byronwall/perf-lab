# perfly

## 0.4.0

### Minor Changes

- 042cfc3: Memory in Node: which functions made objects in a time range, and a surer answer to whether the heap grows. perfly runs a few full collections of its own for this, for about 1.5% of the time, and never counts them as the work of the program.
- b0b93a9: Two large costs are now in the answer. A timer or other work of no request that holds the event loop for 50 ms or more is a finding with its length, in place of "Do not optimize". RAM that grows outside of the JavaScript heap (native libraries, buffers, WebAssembly) has a line of its own, with the function that ran while it grew.
- 9d6593b: `perfly why` says how many cores a Node or Python command kept busy, and why not more. It says what ran while one core or less was busy. For processes of the same kind it says which part of their time they ran, had no free core, or waited for something else. The page has this as a lane and a list, and `perfly compare` has the busy cores and, on macOS, the instructions. It also says what other programs on the machine used, and names the busiest services of the system.
- 66fdf46: For Python processes of the same kind, such as one test run for each job, `perfly why` and the page say what their CPU was for: the start, the imports by package, and their own work. They say what each of them does again: the same calls and the same commands. They also say how much CPU it would save to import once and fork for each job.
- aba9e27: `perfly compare`, its page and its picture show what the whole program used before and after: time, CPU, RAM and disk, and how much of the disk was copies of files. A command now has its own time first, and no longer that of a child process, also when the two commands have other arguments.
- 8ccb9dc: `perfly why` says how much disk a Node or Python command took at its peak and how much is left at the end, beside its CPU and memory. It names the process and the line that wrote, with files, bytes, and bytes deleted again, and the folders that held the most. It says how much of it was copies of other files, which a copy-on-write copy would not take. A clone counts for what only it holds, not for its full size. Programs without a recorder, such as `cp` and `rm`, count for the line that started them.
- 0572432: The heap snapshot of a program in TypeScript can be read By type: which types fill the heap, how many objects each has, and how many bytes, with the text, numbers and lists in them.
- b44554d: Run `perfly cpu DIR` to see all sampled functions by inclusive CPU time, including self time, WebAssembly time and the top caller. Use `--json` for microseconds and full paths. The inspector and CLI share the calculation. Anonymous callbacks on different lines stay separate even when they have the same inferred label.
- 057ff59: The first finding about code names the largest place, not a part of it. A function whose time splits is the finding, with the times of its parts under it, and a function that several others call is one finding with its callers. Time that a program spends behind its own callbacks is now divided among its functions too; before, a finding could show a quarter of the real time. Garbage collection ranks by the same yardstick as code.
- 8d61228: Python: a finding now says when new processes load the main file of their parent again before their work. `multiprocessing` does this with the start methods `spawn` and `forkserver`. The finding names the file, says how many processes loaded it and what that cost, and which lines took most of it.

  A worker process that waits for input from another process no longer gets a finding that offers to save that wait while its parent waits for another process that works. A process that waits for processes that it started now gets a finding that says what those did, and that offers only the time in which none of them worked.

- d891e75: `why --native`: each click, timer or connection of a native program is a request of its own, with its own time and cause. An app with a run loop, or a server that calls `accept`, is no longer one long run.
- 95507a3: `why --native`: when the kernel spends much of a function's time on new memory, the finding says how much, and the next step is to use the same memory again.
- ae6e289: `perfly why --native` names the library that takes the CPU when your own functions do not (`libx264` for ffmpeg), reports a sleep that the run waits for, names the line of a single wait, and no longer gives the advice of Node (`Promise.all`) to a native program.
- 8b5aab1: `why --native`: in a program that ends its main thread in `dispatch_main`, each timer tick or message is a request of its own. A wait that the network code of the system ended, such as a request of `NSURLSession`, is named "network".
- 8ab0523: `why --native` knows which thread ended a wait. When main waits for a lock, a condition, a semaphore, a dispatch queue or group, a pool thread or a Swift task, the path goes on through the thread that did the work, and the finding names that function and says how long main waited while it ran.
- 29cbdcc: A bundled Node command shows the files, lines and names of its source, when the bundle has a source map. perfly finds the places when it first reads a recording and keeps them in its folder, so a later build does not change them. Two functions with one name in one file are now two rows, also with no map. Code of a library inside a bundle counts as the library's.
- c150178: A Python recording says which event added entries to a list, dict, set or deque that a module variable or a class attribute holds, such as `GET /note +540 entries`. An entry counts for an event when it came in while the event was open, in the task or thread in which the event began. All other work is one row. It reads the length, so the numbers are counted, and entries that came in the place of others are not seen. What it cannot tell is "Not known", with the reason. Class attributes have their length over time too.
- 7a2fcba: Python: a read from the pipe of a child process is a wait for that child. Before, a program that sends work to a child and reads the answers was "own code 100%". The answers of one child are one wait; several children in turn are steps that can start together.
- 1311873: A Python recording says what the module variables and class attributes of your files hold at the end, and how long its lists, dicts, sets and deques are over time.
- 7d744a4: `perfly repeats DIR` finds work of the program that it does again. It runs the command of a Node recording once more, and lists the functions with much time that got the same arguments again, with how often and about how much time that is. It chooses the functions itself. `perfly why` names the command when own code is the largest cost.
- 6b10ea0: For a loop of file reads, commands or queries that the program awaits one after the other, `perfly why` gives the saving as a range, "Between 401 ms and 931 ms". The low end removes only the waits inside the calls. The high end removes the calls. Before, the number was the low end alone, and one loop could be two findings. The page and the picture show the range too, where they said "up to" and the low end. This needs a recording of this version for Node. The time in which the program handles other answers while a file call is pending is own code. Before, a program that read and parsed many files together could get no finding for the parsing.

### Patch Changes

- a69e09c: `perfly why --native` runs the program in an `.app` folder. When a script, a program of macOS or a program with the hardened runtime drops the sampler, the finding says which one it is and what to do.
- 62c945b: `why --native` no longer says "Do not optimize" about code that ran while the program waited and nothing is known about who ended the wait.
- f2fb645: The list of where the time of a recording went now ends with what it leaves out: how many waits or calls for which command or file, and whether the command itself or a child process made them. Before, a wait under 5% of the time was missing without a word, and read as if it did not exist.
- 1aa1883: Python: a command that `subprocess.run` ran could count as two waits on a very busy machine. Now it is one.
- 4350fdd: A Python child that only waits for its parent is no longer said to run its own code, and no longer comes first with a saving. Advice to start steps together names `asyncio.gather` or a pool of threads for Python, and not `Promise.all`.
- 6d78cbc: The CPU shares of Python functions are true now. Before, a call that lets other threads go on, such as `os.urandom` or a read of a file, got the time of the code around it: one with 12% of the CPU could show all of it, and a long sort with 45% none. This was so in each recording of a Python program, so make those again before you trust their CPU table, or a finding that names a Python function. Wall times, waits, memory and the CPU of a whole process were right. When more than one thread of a program uses the CPU at the same time, some of this error is still there, and the recording says so. The shares are also rough on a machine with far more work than cores, and perfly now says that in place of "Shares hold". A function that calls itself no longer loses its row in the CPU table of a Node or Python program.
- 737ccda: Python: the server process that `multiprocessing` starts other processes from is now in the recording, up to the time when its imports are done. It is the default on Linux from Python 3.14 on, and it imports the program once more for its children. Before, that time was missing. A wait of the program for that server now says so, in place of "a message from another process".
- 5a04e9c: An answer that rests on fewer than 10 samples says so, and a run with none asks for more of the same work, not for a CPU profile. Python programs are sampled from their start: before, a busy one had no samples in its first 50 ms.
- 4e1a4a2: The list of where the time of a recording went says which process waited for a command or a file, when that was a child process. Before, `50 × a wait for git` in five test runs read as if the command itself had waited.
- 8c6affa: The bar in a picture shows all of the time. Before, steps under a fifth of a pixel were left out, so a command with many short steps had blank parts.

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
