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
perfly why -- python app.py                                    # Python 3.11 or later
perfly attach :3000 --seconds 10                               # a Node server that already runs. It does not restart.
```

Below, `perfly` stands for `npx perfly`. Child processes, workers and services on this machine are recorded too, and linked: click → request → service. A link that loads a new document keeps the clicks of the old one. `why` ends with the exit code of the command, so it can stand in a script.

## Read

- `why` prints the findings, ranked by what they would save, and writes `page.html` beside the recording.
- `page.html` opens on the timeline of all events: requests, clicks and jobs, or the steps of one command. Drag on it to zoom. A small copy stays on top: drag its window to move in time, click it to go back. Click an event to see where its time went, then click a part of it to read the cause, the code and the fix on the right. The fixes are listed there too, for the part of the time in view.
- `perfly root DIR N` prints where the time of one request went.
- Memory is a lane of the timeline and of each event. Click it to open it: what the heap held, what stayed, and the large allocations with the likely function. The list Memory says what each event allocated, what collections took, and which functions make the objects.
- For Node, the list Memory also says what is on the heap at the end, exactly: a map and a list of the variables with their file and line. Click one to see its size, its entries, who else holds the same data, what goes when it lets go, and the lines that fill it. This is from one heap snapshot at the end of the recording. `--no-heap` takes none.
- When the program runs TypeScript, or runs from a `dist` or `build` folder of a TypeScript project, the same snapshot can be read By type: which types fill the heap, how many objects of each, and how many bytes, with the text, numbers and lists that they hold. Below, it counts all texts, numbers, lists and buffers of the heap. A number that is not an object of its own, such as a small whole number or one in a list of numbers, is not counted.
- For Python, the same list says what the module variables and class attributes of your files hold at the end: each variable with its file and line, its entries, who else reaches the same data, the lines that fill it, and the length of a list, dict, set or deque over time. A size is what `sys.getsizeof` says. It is not RAM, and data that only a local variable, a closure or a C extension keeps is not in it. For a list, dict, set or deque it also says which event added the entries, such as `GET /note 540 of 540 entries`. That is counted, and not guessed.
- `perfly compare BEFORE AFTER` says what a change did: the times, the cause that moved, the findings that are gone. It gives no verdict when the machine was busier in one of the two. `perfly page AFTER --before BEFORE` shows the same as a page.
- `perfly explain DIR --json` is for a program or an agent.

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

- Node: about 10 to 25% more CPU for requests of 12 ms, and 2 to 3 times for a server that does almost nothing but await. `--light` costs less and leaves out the line of each await. Read shares and causes from a recording; time a change without the recorder.
- A large program (over 150,000 steps) is stored with the microtasks of one burst joined.
- Memory: Node and Chrome give the heap, the collections and what allocates. Python gives only the RAM of the process and what its module variables hold. In Node, the heap and the buffers leave out what the recorder keeps, but RAM includes it. What RAM means: for Python on macOS it is the footprint of the process, as Activity Monitor shows it. That also has what macOS compressed or moved to disk, and leaves out most pages of files. For Python on Linux it is the resident size (RSS), without what was moved to swap. For Node it is the resident size on both systems, so on macOS it can fall when the program let go of nothing. What an event allocated is an estimate: the heap is read between steps, at most once a millisecond. A recording from before memory was added must be made again.
- Python variables: the first process walks them when it ends, after its recording is written. A process that a recorded process started or forked walks them only when perfly ends the program: with `--drive`, `--seconds` or Ctrl-C. So a worker of gunicorn or `uvicorn --reload` has its data, and a child that ends by itself does not make its parent wait. The page and the text say how many children were not read. The time of the walk of a child is not in the times of its parent. But a part of it in which the parent or another child of it ran code, or had a request open, stays.
  When perfly ends a program, a process that still writes its recording or reads its variables is not cut off: for at most 25 s, and the program is gone after at most 55 s. Then perfly waits at most 60 s in all for what is still being read.
  Reading the files and the walk stop after 2 s of processor time (`PERFLY_WALK_MS`), or after 10 s in all. To add up what the walk reached then takes 1.0 to 1.7 s more of processor time for a million objects or more, also with 20,000 variables. So the end takes up to about 4 s of processor time, and longer on a busy machine. Where a limit is met, the page says so: what the walk did not reach is not counted. No code of the program runs, and only names that are in the code, class names, places, counts and sizes are stored. A class attribute counts as `Registry.items`, when a `class` statement in your files makes the class. Its length over time is there when the class is at the top of a module or in such a class. The table that holds the attributes of an object is often not counted. Forked processes that perfly ends count shared data once each. The data of a numpy view and the objects in a numpy array count, but the texts of its string type do not.
  On the Python demo (540 requests in 4 s, a busy M3 Pro), about 67 readings of the lengths took 10 to 13 ms of processor time, under 2% of the program's. With and without them, six runs each in turn, the program took 0.54 to 0.88 s and 0.58 to 0.89 s of processor time: the difference is too small to see. At the end, the walk and its file took 0.44 to 0.64 s of processor time (0.53 to 0.83 s in all) for about 37 MB of data.
- The heap snapshot: each main process of Node takes one when it ends, or when `attach` stops. The program waits for the write only. Another process reads it and stores sums: names of variables and types, field names that are in the code, places, counts and sizes, and no data of the program. Data that a CommonJS module exports under keys that are not in its code is listed as `module.exports`, without the keys. The snapshot file has no name while it is written and read, so nothing is left when a process is killed. If the reading fails, the recording is whole and says so.

  | Program (M3 Pro) | On the heap | The program waits | Then the reading | RAM of the reader |
  |---|---|---|---|---|
  | Small | a few MB | 0.17 s | 0.07 s | |
  | A large server, much of it long texts | 162 MB | 0.9 s | 0.8 s | up to about 560 MB |
  | Many small objects | about 150 MB | 4.4 to 4.8 s | 3.5 s | 1.47 GB |

  The number of objects sets the cost, more than their size. Almost all of the wait is V8, which makes the snapshot.

  There is none with `--light`, for a heap over 1 GB, for a child process that lived less than a second (also one of `spawnSync`), for worker threads and for Chrome. A program that waits for a recorded child waits for its snapshot too. A process that ended before the recording did is listed on its own, at its own end.
- By type: a snapshot does not know types. An object gets a type when the type has the fields that show in the snapshot, and each other field of the type is optional or can be a number (small whole numbers do not show). A type from a file that ran comes first, and the row says when more than one type fits. An object with one visible field gets a type name only when no other type fits, and the row says that it can be another. The count of a type has only the objects that a variable keeps. Types come from the TypeScript files that ran and from what they import, also with `import type` and with the `paths` of the nearest `tsconfig.json`. Code that the program never loads gives none, and neither does a `.d.ts` file that nothing imports. A program that runs only from `dist` or `build` gets the types of its whole folder, and each row says that it can be another type. On the large server above this makes the reading about 0.6 s longer. When it takes more than 20 s, there is no By type, and the page says so. Values are not compared. Field names are stored only when they are names in the code.
- A variable has a line only when its file is the code that ran. With tsx, Vite and other tools that change the code, it has its name and no line.
- Which event fills a variable, and what each event left behind: this is likely, and never a proof. An event is named only when the file shows every use of the variable and of the data taken out of it, and each one is known: a read that gives no object to other code, or a known way to add. For any other use the page says "Not known", and which line it is. So most variables have no event: in 7 projects, 53 of 419 module variables with lines that add can get one. Data from the start, methods of your own classes, a list that waits for a batch, and code that did work for more than one event at once give none.
  The event is the one that ran the line that adds: seen in the CPU samples, or where async work began. When a loop, a branch, an early way out or an `await` stands before that line, only a sample of the line itself counts. A function from another file that throws before the line is not seen, so an event that only fails there can be named.
  How often code was seen measures time, and not bytes. So a variable's bytes count for an event only when it is the only one seen, at least 5 times, and all lines that add were seen. For two or more, the page lists how often each was seen, and the bytes are "not known". Entries can be deleted again: the page does not say how much of what an event added is left. Memory that rises while an event runs is shown beside it at most, because two events that always run together rise together. A variable without a line has no event. Python has its own way, below.
- Python, which event added the entries: the recorder knows when the code of an event starts and stops on a thread. At both moments it reads the length of the lists, dicts, sets and deques that are module variables or class attributes. A change between the two is the work of that event, when no other thread ran. It reads only the length of the built-in type, so no code of the program runs. The rest is "Not known", with its count and its reason:
  - two threads ran in that time, or a thread that the recorder does not know, or `gevent` or `trio` is loaded
  - the change came outside of any run that the recorder sees
  - the entries were there before the first event, or the variable got another list. The entries of the old one are not counted
  - a worker did it: the code took something from a `queue.Queue` or `asyncio.Queue` that another event had put there, another event ended its wait, or its task or thread lives on after the event that started it. Work that an event leaves for after its end is therefore "Not known" too. In FastAPI, most of what a route with a plain `def` adds is "Not known", because its threads serve all requests
  - the count was off, to keep its cost low

  It is a change of length. What came in and went out inside one run is not seen. So "540 of 540 entries" stands there only when each entry of the end was seen to come in and no run made it shorter. One case gets past this: a run that empties a list and puts the same objects back in the same places. The event it names did add them, but the page does not say that they went out in between. Otherwise the page gives the changes, such as `+100 −20`, and says that it does not know which event put in what is there now. For a set this is always so. Only the entries of the variable itself count: when `rooms` is a dict of lists, what goes into the lists is not counted. A list in an attribute of an object is not counted at all.
  An event gets the bytes of a variable ("Left behind by") only when it alone added all entries, and what they hold did not change later. For that, perfly compares the lists and dicts inside each entry, but in a long one only the first 16 parts. When an entry holds an object of a class, the bytes are "Not known".
  Not seen: a worker that finds its work by looking again and again, with no queue and no wait, counts for the event that started it when that event has not ended. A signal handler counts for the event that it interrupts, or for another thread that runs at that moment.
  Cost: one reading takes about 0.3 to 0.5 us, and there are two for each run. When all of them together take more than 1% of the processor time of the program and 10 ms (`PERFLY_COUNT_MS`), the count stops for a while, first for the variables that never grew. What is always on (the clock at each run, the hooks for queues and waits) comes on top. Against the version before, in processor instructions, the Python demo took 2.1% more in all (six runs each in turn), of which the count is 1.4%, because the program is so short that the 10 ms show. A program with about 100,000 very short runs took 2.2% more (five runs each), of which the count is 0.9%. There the count was off most of the time, and 8% or less of the entries of the one event got it: the rest is "Not known".
- Functions that made it: the samples are kept in slices of time. With a zoom, each slice that has a part in it counts whole, and the page says which time that is.
- Full collections of our own: in Node, perfly runs one from time to time, so that it knows what stays and who allocated when. The first is after one second or later. It waits for an idle moment if one comes, and starts one only when the likely time of all of them is under 1.5% of the recording. One can take longer than was likely on a busy machine. So a recording that ends just after a slow one can be over 2%. That time has its own cause, "perfly itself", and is never the work of an event. Because of them the program collects less by itself. They can also clear a `WeakRef` and run a finalizer earlier than without perfly.
- What stays on the heap is drawn only where full collections ran. Between two that are more than a quarter of the recording apart there is no line, and the trend needs three in the middle half.
- Not seen: who holds Python's GIL, time in the kernel before a server reads a request (unless the caller is recorded too), other languages, and services on other machines.

## How it is built

`record/` holds the recorders, which only append to a log and write one file for each process at exit. `src/load.ts` joins the files. `src/engine/` is the analysis: `ledger` (where the time went), `replay` (what a fix saves), `blame`, `cohort` (slow against typical), `findings`. It needs no Node, so the page runs the same code. `patients/` are programs with planted faults and the truth about each.

In a clone, `node src/cli.ts` is the command. `pnpm build` makes the page that it writes.

`pnpm test` and `pnpm check`. A change that the package ships needs a changeset: see [.changeset/README.md](.changeset/README.md).

`site/` is the landing page, [byronwall.github.io/perfly](https://byronwall.github.io/perfly/). `pnpm site` builds it, and a push to `main` publishes it. [site/README.md](site/README.md) says how to make its recording and pictures again.
