# perfly

Says what every request, click or command waited for, who caused the wait, and what a fix would save.

**Problem:** A profiler shows where the CPU was busy. Most slow requests are slow because they wait: for another request's code on the event loop, for a lock, for a pool with two places, for steps that run one after another. A flame graph shows none of that.

**Solution:** perfly records every async step of a program that you did not change, and which step let it go on. Then it walks back from the end of each request. Each microsecond gets one cause and one culprit, so the parts add up to the whole time. A replay of the recording says what a fix would save, and what then limits it.

**First step:** `npx perfly why -- node server.js`

## Record

No install and no change to your program. perfly needs macOS and Node 24.2 or later. Python programs need Python 3.11 or later.

```bash
perfly why -- node build.js                                    # a command
perfly why --port 3000 --drive 'node load.mjs' -- node server.js   # a server, and what to do with it
perfly why --url http://localhost:3000 --click '#save' -- node server.js   # real clicks in Chrome, linked to the server
perfly why --url http://localhost:3000 --do 'type #search => red shoes' --do 'wait .result' --click text=Buy   # a whole flow. Before a click that asks "Are you sure?": --do 'answer yes'
perfly why -- python app.py                                    # Python 3.11 or later
perfly attach :3000 --seconds 10                               # a Node server that already runs. It does not restart.
```

Below, `perfly` stands for `npx perfly`. Child processes, workers and services on this machine are recorded too, and linked: click → request → service. A link that loads a new document keeps the clicks of the old one. In a page, each web worker is a thread of its own, and its work belongs to the click that asked for it. An action ends when the page and its workers are quiet. Names and lines come from the source maps, if the build has them. `why` ends with the exit code of the command, so it can stand in a script.

## Read

- `why` prints the findings, ranked by what they would save, as soon as the program has ended. Then it prints the command that makes the page: `perfly page DIR --open`. With `--open` or `--page`, `why` makes it itself. Above the findings it says where the CPU time of the whole recording is, in your code, in libraries and in Node, with the place to start, and which lines ask for files or start commands. For Node it says how long perfly itself worked, and does not count that as your code. Python's file calls are not in it.
- The page, `page.html` in the folder of the recording, opens on the timeline of all events: requests, clicks and jobs, or the steps of one command. Drag on it to zoom. A small copy stays on top: drag its window to move in time, click it to go back. Click an event to see where its time went, then click a part of it to read the cause, the code and the fix on the right. The fixes are listed there too, for the part of the time in view.
- `perfly cpu DIR` lists every sampled function, including libraries, runtime and WebAssembly, in descending order of inclusive CPU time. There is no cutoff. Each stack contributes once per function, even in recursion. Inclusive times overlap. Self time counts only the leaf. Wasm time counts samples with a WebAssembly leaf. The top caller is the direct caller with the most inclusive time at the outermost occurrence.
  - Like the function inspector, the table groups a recorded name within a file across lines, including across awaits. Two same-named functions in one file can share a row. The row shows the earliest sampled line. Anonymous frames use their line, and Python expressions use the definition line when available.
  - `perfly cpu DIR --json` gives `sampled` and `rows`. Each row has `name`, `file`, `line`, inclusive `us`, `self`, `wasmUs`, the caller `from` and its contribution `fromUs`. Match `fromFrame` to the caller’s `frame` in the same table. It is null for a row without a caller. Duplicate labels include a frame number. Times are microseconds. `share` is a fraction of sampled CPU, including samples without a stack. Native thread samples can include waits and are reported separately as `native`.
- `perfly repeats DIR` finds work of a Node program that it does again. It runs the recorded command once more, so use it only for a command that is safe to run twice. It counts the calls of the functions with much time, and compares their arguments. It lists each function that got the same arguments again, with about how much time that is. The same arguments do not prove the same answer, since a function can also read other state. A function that begins with a loop, or whose arguments are very large, is listed as not compared.
- `perfly root DIR N` prints where the time of one request went.
- `perfly slow DIR 'GET /shop'` says why the slow ones of a kind are slow: the slowest 5% against the middle, by cause, with the own time of each function that caused it, and the next 10% when another cause is first there. When no cause sets them apart, it says so. It needs 40 events; with fewer it only ranks them. It lists a value that the slow ones share only when at least 5 of them have it, more often than chance gives.
- "Asked again" lists the files, folders, commands and queries that one request asks for many times, with the line of the call. The recorder decides at each call what it is about. For a file that is its full path, how it is read, and its size and times on the disk before and after, so a change by any program counts. For a command it is each argument in full, the folder, the environment and the input, and no recorded write or other command may come in between. A wait of 2 ms or more also ends a repeat, since such code wants a new answer. When perfly cannot tell, it lists nothing and says how many it left out. What each request asks for once is a question, since only you know if an old answer is good enough.
- Memory is a lane of the timeline and of each event. Click it to open it: what the heap held, what stayed, and the large allocations with the likely function. The list Memory says what each event allocated, what collections took, and which functions make the objects.
- For Node, the list Memory also says what is on the heap at the end, exactly: a map and a list of the variables with their file and line. Click one to see its size, its entries, who else holds the same data, what goes when it lets go, and the lines that fill it. This is from a heap snapshot at the end. A program that is stopped, such as a server, has one, and `attach` takes one: `--no-heap` takes none. A command that ends by itself has one only with `--heap`. The findings come first, and the lines from the snapshot follow when it is read.
- `perfly compare BEFORE AFTER` puts two recordings side by side. It says what was measured, and not why a time changed. A count is exact, so the summary starts with the calls that are not the same. A time is not: two recordings of the same code can differ by 2 times on a calm machine and by more than 10 times when another program writes to the disk. So perfly says that a time changed in one case only, and prints "needs more recordings" or "too close to tell" in all others: `perfly compare B1 B2 B3 -- A1 A2 A3` has 3 recordings or more of each side, made in turn (before, after, before, after), all of one side are under all of the other, and the two sides are farther apart than the recordings of one side are.

  For each kind of request it shows:
  - the median, the 95% value, and where the mean went.
  - "machine alone": where the median would be if the request had felt the machine as two fixed pieces of CPU work did, from the fast tenth of one recording against the slow tenth of the other, and a quarter more. It is an estimate for code that waits for nothing. The disk, the network and other programs are not measured, so a time outside it is not told by that. A recording of less than one second has no such range.
  - the calls seen for each request: file operations, network calls, database calls, child processes, thread pool jobs and DNS lookups. One `readFile` is several file operations. Raw sockets are not counted, and in Python only calls that took 0.1 ms or more are.
  - how the requests came: how many, how far apart, how long nothing was at work before one came ("idle before"), and how many were at work at once. The last two can also follow from the times: longer requests overlap more and leave less idle time.

  Then it lists what else was not the same: the command, the runtime with its flags, `NODE_OPTIONS`, `NODE_ENV`, `UV_THREADPOOL_SIZE` and the variables that Python documents (for a page: Chrome's version, the window size, `--show` and `--slow`), the machine, the load, the calls, the addresses, the answers, and how many failed or did not end. Counts are listed when they differ at all, and the times and rates of the load when they differ by more than 10% (for the idle time: 10% of the time between arrivals). A command that ends with the same exit code on both sides, such as a linter that finds errors, counts as ended and has its times. In `--json`, a time that was not measured is `null`, and `told` is `yes`, `more` or `close` for each time. It does not compare the code, the data, the order of the requests, other variables, or what other services did. `--json` gives the same as JSON, and `perfly page AFTER --before BEFORE` shows the same as a page.

  A setting can hold a path or a secret, so a recording keeps a value only when it is the number of a known option or a known word, such as `--max-old-space-size=300` or `PYTHONMALLOC=debug`. For any other value, such as `PYTHONPATH`, `--require` or an own word in `NODE_ENV`, it keeps the name and a mark of 24 bits. The mark shows that two values differ. It does not give the value back, but it can confirm a guess. Other variables are not read. The command is kept as you typed it. So are the other options of `why` and `attach` and the folder they ran in: the text that the page copies for an agent uses them to record again. The values of `--drive` and `--url` are not saved there, so the text asks for them. A recording of a page in Chrome still holds the addresses of the page and of its requests, and with no server command it takes the URL as its title and command.
- `perfly picture DIR F1` draws one finding, and `perfly picture AFTER --before BEFORE` draws before and after, as PNG and SVG, light and dark, 1200 by 630. It writes them into the folder of the recording. It needs Chrome.
- `perfly spans DIR cache region --json` groups spans by name, cache and region. Omit the attribute names to group by name alone. Missing values appear as `null`. Each row counts completed spans (`count`) and spans with no confirmed end (`incomplete`) separately. A span ending exactly at the recording boundary can be a partial observation. It goes in `incomplete`. `us` sums completed durations in microseconds. Nested and concurrent spans can overlap. A sum can exceed elapsed time.
- `perfly explain DIR --json` is for a program or an agent. The files of a recording are compressed, so read them with this and not by name.
- `perfly pack DIR...` compresses the recordings of an older perfly. They can also stay as they are: every command reads both.

Each number says how it is known. **measured**: the recorder saw it. **inferred**: it follows from what the recorder saw. **bound**: the true value is at most this. What nothing explains is `unknown`; it is never spread over the other causes.

A saving is a prediction from a replay of the recording. In a test on the demo shop with real fixes and three recordings of each, the prediction for the code that was fixed was 1 to 25% higher than the measured saving. Side effects on other requests were not reliable. The size of a pool was not proven: those recordings were too noisy.

## Name what only you know

The recorder needs no change to the program. With the SDK it can use your words. Without a recorder the SDK only calls your functions, so it can stay in the code.

| | JavaScript (`perfly/sdk`) | Python (`sdk/python/perfly.py`) |
|---|---|---|
| A named part | `span('render page', () => render(items))` | `with span('render page'):` |
| A job that somebody waits for | `root('nightly totals', () => totals())` | `with root('nightly totals'):` |
| Facts that explain the slow ones | `note({ cache: 'miss' })` | `note(cache='miss')` |
| The answer is usable now | `usable()` | `usable()` |
| A lock or a pool of your own | `resource('sessions', 2).hold(fn)` | `named(Semaphore(2), 'sessions')` |
| A queue of your own | `run = handoff()`, later `run(fn)` | the same |

With facts, the page can say "the slow 5% are the cache misses".

## What it costs, and what it cannot see

- Native programs (C, C++, Rust, Swift, Go), with `why --native -- ./program`: a sampler inside the program takes the stack of every thread each millisecond. A thread with no CPU in a system function that waits gives a wait: a lock, a sleep, a disk call, a child process, a wait for another thread. The sampler holds no file descriptor and takes no signal of the program. The samples are in shared memory until the program ends, about 0.1 to 0.2 MB a second for two small programs, so a program that searches files does not find them. Measured: 0.1 to 0.25 s more CPU for a run of 0.3 to 1.5 s, and no change of its elapsed time outside the noise. Limits: a wait under 1 ms is missing. The sampler also notes each call to the kernel that wakes a thread. So a wait for a lock, a condition, a semaphore, a dispatch queue, the main queue or another thread goes on through the thread that ended it, when only one thread can have done so. When two can, or when another process did, the wait stays a wait. A `read` can be a file, a pipe or a socket: a wait whose name does not decide what it is says `[inferred]`. After an exec only the last program is shown. Time of the command with no sample, for example after it became a program that refuses the sampler, is `unknown`. A process that the command started is shown up to its last sample. More than 1,024 threads at once, or more than 4 GB of samples, are cut off, and the recording says so. No bytes and no counts. A stripped program shows addresses, and Rust names stay mangled. A program that Apple signs, one with the hardened runtime, and one started through a shell or `/usr/bin/env` refuse the sampler, and one built for Intel is not sampled: they run as normal, and the recording says that native detail is missing.
- Node: about 10 to 25% more CPU for requests of 12 ms, and 2 to 3 times for a server that does almost nothing but await. `--light` costs less and leaves out the line of each await. Read shares and causes from a recording; time a change without the recorder.
- A large program (over 150,000 steps) is stored with the microtasks of one burst joined.
- Memory: Node and Chrome give the heap, the collections and what allocates. Python gives only the RAM of the process. In Node, the heap and the buffers leave out what the recorder keeps, but RAM includes it. What an event allocated is an estimate: the heap is read between steps, at most once a millisecond. A recording from before memory was added must be made again.
- The heap snapshot: each main process of Node takes one when Ctrl-C, a signal or perfly stops it, or when `attach` stops, and with `--heap` also when it ends by itself. When you stop a program by hand, a child that got a SIGTERM takes none without `--heap`, since a program can end its own children that way. The program waits for the write only. Another process reads it and stores sums: names of variables and types, places, counts and sizes, and no data of the program. Data that a CommonJS module exports under keys that are not in its code is listed as `module.exports`, without the keys. The snapshot file has no name while it is written and read, so nothing is left when a process is killed. If the reading fails, the recording is whole and says so.

  | Program (M3 Pro) | On the heap | The program waits | Then the reading | RAM of the reader |
  |---|---|---|---|---|
  | Small | a few MB | 0.17 s | 0.07 s | |
  | A large server, much of it long texts | 162 MB | 0.9 s | 0.8 s | up to about 560 MB |
  | Many small objects | about 150 MB | 4.4 to 4.8 s | 3.5 s | 1.47 GB |

  The number of objects sets the cost, more than their size. Almost all of the wait is V8, which makes the snapshot.

  There is none with `--light` alone, for a heap over 1 GB, for a child process that lived less than a second (also one of `spawnSync`), for worker threads and for Chrome. A program that waits for a recorded child waits for its snapshot too. A process that ended before the recording did is listed on its own, at its own end.
- A variable has a line only when its file is the code that ran. With tsx, Vite and other tools that change the code, it has its name and no line.
- What stays on the heap is drawn only where full collections ran. Between two that are more than a quarter of the recording apart there is no line, and the trend needs three in the middle half.
- "Asked again" covers Node only. The queries are those of `node:sqlite`, `better-sqlite3` and `pg`, without their values. Not in it: `existsSync`, `statSync`, streams, reads through an open file, `readFileSync` with a URL, listings with `recursive`, and commands that share the input of the program or get messages from it. For commands and queries, it does not see a change that a program outside of the recording makes.
- A loop that sends one SQL statement many times in a row is recorded as one part with a count. After the first 20,000 parts, a statement has no source line.
- "No difference" is a rule with limits, not a proof. A cause with a very long tail of its own can be named when nothing special happened, and one that adds less than the ordinary spread can stay hidden.
- Not seen: who holds Python's GIL, time in the kernel before a server reads a request (unless the caller is recorded too), other languages, and services on other machines.

## How it is built

`record/` holds the recorders, which only append to a log and write one file for each process at exit. When the answer is printed, `why` compresses these files (`proc-*.json.gz`, about a twelfth of the size). `src/load.ts` reads both forms and joins the files. `src/engine/` is the analysis: `ledger` (where the time went), `replay` (what a fix saves), `blame`, `cohort` (one set of events against another), `again` (repeats), `findings`. It needs no Node, so the page runs the same code. `patients/` are programs with planted faults and the truth about each.

In a clone, `node src/cli.ts` is the command. `pnpm build` makes the empty page that `perfly page` fills.

`pnpm test` and `pnpm check`. A change that the package ships needs a changeset: see [.changeset/README.md](.changeset/README.md).

`site/` is the landing page, [byronwall.github.io/perfly](https://byronwall.github.io/perfly/). `pnpm site` builds it, and a push to `main` publishes it. [site/README.md](site/README.md) says how to make its recording and pictures again.
