/** What a recorder saw, after `load.ts` joined the files of every process. Recorders write it, the engine reads it, the page embeds it.
 *  Every time is a whole number of microseconds since the recording started. An Id is an index into the array of that kind; -1 is "none". */
export type Us = number;
export type Id = number;

export type Recording = {
  meta: Meta;
  threads: Thread[];
  roots: Root[];
  nodes: Node[];
  /** Sorted by thread, then t0. Runs on one thread never overlap. */
  runs: Run[];
  resources: Resource[];
  holds: Hold[];
  /** Sorted by thread, then t0. */
  pauses: Pause[];
  spans: Span[];
  frames: Frame[];
  /** Frame ids, outermost first. */
  stacks: Id[][];
  /** Sorted by thread, then t. A sample stands for the `us` before `t`. */
  samples: Sample[];
  /** When the recorder's own work took the thread: for Node from samples, for the files of Python by the CPU clock. It is in no sample above. See `Meta.apart`. Sorted by thread, then t. */
  recorder: Omit<Sample, 'stack'>[];
  /** Sorted by thread, then t. */
  memory: Memory[];
  /** What made objects on the heap, in slices of the recording. Sampled, so the bytes are an estimate. */
  allocs: Alloc[];
  /** What was on the heap at the end, for each process that has a snapshot. */
  kept: Kept[];
  /** The files that the command changed. Absent: the recorder did not look. */ disk?: Disk;
  /** The processor over time, for each process. Absent in an older recording. */ cores?: Cores[];
};

export type Again = { cwd: string; args: string[] };
export type Meta = {
  title: string;
  command: string;
  date: string;
  /** The arguments of `perfly` that made the recording, without `--out`, `--page` and `--open`, and the folder it ran in. */
  again?: Again;
  /** Length of the recording. */
  end: Us;
  machine: string;
  /** How many cores the machine has, and how many of them are the fast ones, when it has two kinds. */
  cores?: { all: number; fast?: number };
  /** The CPU time of all programs on the machine, counted from some time before. */
  machineCpu?: [t: Us, us: Us][];
  /** Services of the system that used the CPU while the command ran, and how many cores on average. They can have worked for any program. */
  services?: { name: string; cores: number }[];
  /** For each process: its program, and what it noted. */
  noted?: ({ of: string } & Noted)[];
  /** What the recorder could not see: dropped events, a process without a recorder, a library it does not know. */
  gaps: string[];
  /** How many Python processes did not read what their module variables hold: a child that ends by itself does not, because its parent can wait for it. */
  unread?: number;
  /** The recorder of at least one process told how long its own work took. Absent: that time is not known, and it is in the code of the program. */
  apart?: true;
  /** How long two fixed pieces of work took at each time, in microseconds: a loop with numbers, and one that makes objects. Longer means that the machine was busy or slow. An older recording has only the loop. */
  pace?: [t: Us, loop: number, made?: number][];
};

export type Thread = { name: string; pid: number; runtime: 'node' | 'python' | 'browser' | 'native'; /** Native: a thread of the pool of the system. It can take one job after another between two samples, so who gave it a job is never certain. */ pool?: true; /** The main loop, or a worker. */ loop: boolean };

/** The thing a person waits for: a request, a click, a command, a job. */
export type Root = {
  kind: 'http' | 'command' | 'interaction' | 'job';
  /** The group it belongs to, such as `GET /api/board`. No ids or query strings. */
  name: string;
  t0: Us;
  /** -1 when it had not ended when the recording stopped. */
  t1: Us;
  /** The node whose run began it, and the node whose run ended it. */
  first: Id;
  last: Id;
  failed: boolean;
  attrs: Record<string, string | number>;
  /** In a page: how many requests it sent. Its waits do not say that, for two can wait for one request, and nobody waits for some. */
  sent?: number;
  /** The root that caused this one from another process. */
  parent: Id;
};

export type IoKind = 'net' | 'fs' | 'db' | 'dns' | 'child' | 'threadpool' | 'other';

/** The end of the detail of a wait of a native pool thread whose work no record ties to one thread. Its creator is the work that the thread did before, which is a guess: the ledger marks all before it. */
export const GUESS = 'the path before it is a guess [inferred]';
/** In a gap: what comes after it, up to the last sentence, is what the person can do to see more. */
export const TO_RECORD = 'To see inside: ';
/** The innermost frame of a native sample in which the kernel worked for the thread and the thread made no call to it: mostly the first touch of new memory. */
export const NEW_MEMORY = 'new memory: the kernel gives the page';

/** One async step: a thing that is created, may wait, and then runs. */
export type Node = {
  /** entry: a run with no recorded cause, such as program start or a new connection. reaction: code after an await, or a `then`. */
  kind: 'entry' | 'reaction' | 'timer' | 'io' | 'tick' | 'immediate';
  /** The runtime's own name for it: PROMISE, Timeout, FSREQPROMISE, asyncio.Handle. */
  type: string;
  init: Us;
  /** The node that was running at init. */
  creator: Id;
  /** For a reaction: the promise or future it waits for. */
  trigger: Id;
  root: Id;
  /** Stack at init. The innermost frame of the user's own code is the site. */
  stack: Id;
  /** When a promise or future settled, and the node that was running then. -1 when it never did, or is not a promise. */
  settled: Us;
  settler: Id;
  /** For a timer: its delay. */
  delay: Us;
  /** For I/O. `detail` is a SQL text, a file, a host and path, or a command. */
  io?: { kind: IoKind; detail: string; /** When it is known to be done, if anything measured that. */ done?: Us; /** The child process whose pipe is read. All reads of one child wait for that child. */ child?: number };
  /** The grant this node waited for. */
  hold?: Id;
};

export type Run = {
  node: Id; thread: Id; t0: Us; t1: Us;
  /** The loop iteration, when the runtime tells. Counts up on one thread. */
  turn: number;
};

export type Resource = { name: string; kind: 'lock' | 'pool' | 'threads'; capacity: number };
export type Hold = { resource: Id; /** The root that asked. */ root: Id; request: Us; /** -1 when it never got it. */ grant: Us; /** -1 when it never let go. */ release: Us; /** Stack at the request. */ stack: Id };
export type Pause = { thread: Id; kind: 'gc' | 'gil'; t0: Us; t1: Us; detail: string; /** Bytes on the heap at its start and its end. -1: not known. */ before: number; after: number;
  /** perfly caused it: the full collection at the end of a slice of the allocation sampler, with all the time that it held the thread. No run is in it.
   *  It is never the program's work, but what it left on the heap is a real reading. */ ours?: true };
/** A named part, from the SDK or from a library the recorder knows. */
export type Span = { atEnd?: boolean; name: string; root: Id; parent: Id; node: Id; t0: Us; t1: Us; attrs: Record<string, string | number>; /** Where the call was made. The recorder for Node has it. */ stack?: Id; /** For a call that the recorder timed: when it gave control back to the code that made it. */ back?: Us };
export type Frame = { name: string; file: string; line: number; kind: 'own' | 'lib' | 'sys'; /** Where the function begins, when the recorder knows it. `line` can be one that ran: always for a lambda or a generator expression of Python, and for a step of Node. */ def?: number; /** Only in the file of a process: it finds the place in a source map. */ col?: number };
export type Sample = { thread: Id; t: Us; us: Us; stack: Id };

/** Bytes at one moment. `rss`: what the whole process has in RAM. For Python on macOS this is its footprint, which also has what macOS compressed. `heap`: what the objects of this thread take. `buffers`: what they keep outside of the heap. -1: not known. */
export type Memory = { thread: Id; t: Us; rss: number; heap: number; buffers: number; /** What V8 took from the system for that heap, also where no object is now. */ held?: number };
/** `t0` to `t1`: the slice of the sampler in which they were made. */
export type Alloc = { stack: Id; bytes: number; t0: Us; t1: Us };

/** What one process had on its heap at the end, from a snapshot: counts, sizes and names of variables, and never a value of the program.
 *  Each byte counts once, so `total` is the sum of `bytes` in `variables`, of `smaller.bytes`, and of the four rests.
 *  Python has no snapshot: see `walk`. */
export type Kept = {
  pid: number; /** When the process ended, and the snapshot was taken. */ end: Us;
  /** All bytes of the snapshot, and the part of them outside of the heap: buffers, and texts that are not on it. */ total: number; outside: number;
  /** The largest first. */ variables: Variable[]; smaller: { n: number; bytes: number };
  rest: { /** Kept by no variable that has a name, such as a local variable of a function that waits. */ unnamed: number; /** Functions, compiled code, source text and the engine's tables. */ code: number; /** What the variables of Node itself keep. */ node: number; /** What only perfly keeps. */ recorder: number };
  types?: ByType;
  /** Python: the sizes are what `sys.getsizeof` says of all that the module variables reach, and not the whole heap. The rests are
   *  zero because nothing is known of what else there is. `took`: the time of the walk. `cut`: it stopped at its time limit.
   *  `stopped`: perfly ended the program, so this process lived to the end of it. */
  walk?: { took: Us; cut: boolean; stopped: boolean };
  /** Why there is no `types`: the sources took too long, or their reading failed. */ untyped?: 'late' | 'failed';
};
/** What a variable or a type is made of: how many of each kind of thing, and their bytes. */
export type Inside = { kind: 'text' | 'objects' | 'lists' | 'numbers' | 'buffers'; n: number; bytes: number };
/** The bytes of the variables again, by type of object: the sum of `rows`, `smaller` and `loose` is the sum of `variables` and `smaller` of `Kept`. */
export type ByType = {
  /** Whether the project has TypeScript object types. */ typed: boolean;
  /** The largest first. */ rows: TypeRow[]; smaller: { n: number; bytes: number };
  /** What no object with fields holds. */ loose: { bytes: number; inside: Inside[] };
  /** Totals over the whole heap. The same bytes are in the numbers above. */ raw: { kind: 'text' | 'numbers' | 'lists' | 'buffers'; n: number; bytes: number }[];
};
export type TypeRow = {
  /** A TypeScript type that has the fields of these objects, a class, objects with the same field names, or all other objects. */ what: 'type' | 'class' | 'fields' | 'other';
  /** Of the type or class. Empty when the name of a class is not in the code. */ name: string; file: string; line: number;
  /** Another type can have these fields too. */ like?: boolean;
  /** Field names that are in the code, and how many more there are. */ fields?: string[]; more?: number;
  /** How many objects. */ n: number; /** Their own bytes, and the texts, numbers, lists and tables that they hold. */ bytes: number; inside: Inside[];
};
/** All variables that one declaration made, such as four caches from four calls of one function. */
export type Variable = {
  name: string; file: string; /** 0: not found in the file. */ line: number; /** How many there are. */ times: number;
  /** What counts for it: all that it reaches, except what a variable that reaches more has. */ bytes: number;
  /** What goes when only these let go, which is less when others keep the same data. -1: not known. */ frees: number;
  /** Of the largest of them: such as Map or the name of a class, its bytes, and its entries when they can be counted. */ largest: { what: string; bytes: number; entries?: number; /** How the entries are known: Node does not show small whole numbers. */ sure?: 'exact' | 'least' | 'most' };
  inside: Inside[];
  /** Bytes of texts that are there more than once, without the first of each. `alike`: only their size and their first 1,024 letters are known to be equal. */ copies: number; alike: number;
  /** Who else reaches how much of the same data. */ also: { name: string; file: string; line: number; bytes: number }[];
  /** Lines that put something in it. */ adds: number[];
  /** Python: the entries of a list, dict, set or deque over time, only where their number changed, and at the last look. */ lengths?: [Us, number][];
  /** Python: which event changed that length. */ counts?: Counts;
};

/** How the length of a Python list, dict, set or deque changed. `steps`: an event, and what it added and removed while it was open, in the task or thread in which it
 *  began. In place of an event: -1 other code, -2 more than one thread ran, -3 perfly did not read, to keep its cost low, -4 perfly could not say which code ran. */
export type Counts = { /** Entries when the count began. */ before: number; steps: [Id, number, number][] };

/** What the reader of a snapshot writes: `heap-<pid>.json`. `failed`: why there are no sums. */
export type HeapFile = { kept: Omit<Kept, 'end'> } | { failed: string } | { /** No variable holds data. */ nothing: true };

/** One change of a file, as one process saw it. Bytes are what only this file holds: on APFS a clone shares its blocks, so it holds none until it changes. */
export type DiskOp = {
  /** put: it was written. found: a program without a recorder left it, and perfly saw it when that program ended. drop: it was deleted. move: it has another name, and has no
   *  bytes here. gone: a program without a recorder deleted all that has this path or is below it. */ op: 'put' | 'found' | 'drop' | 'move' | 'gone';
  t: Us; path: string; /** The number that the file system gives it: a file keeps it when it gets another name. */ ino?: number; bytes?: number;
  /** All its blocks, when it shares some of them. */ of?: number;
  /** It was there before the command, with `was` bytes. */ old?: 1; was?: number;
  /** It was made or emptied for this, so all its bytes were written. */ full?: 1;
  /** When it last changed, for a file that this process did not write. */ made?: Us;
  /** The file that it is a copy of, or for a move its name before. */ from?: string;
  /** The program without a recorder. */ by?: string;
  /** Whether it shares blocks is not known, so its bytes are the most that it can hold. */ most?: 1;
  stack: Id; node: Id; root: Id };
/** What one process writes: `disk-<pid>.json`. `took`: how long the looking took, in the time of the program. For looks from a thread of the recorder, their CPU. */
export type DiskFile = { pid: number; took: Us; ops: DiskOp[] };
/** `free`: the free bytes of the volume of the folder that the command began in, which other programs change too. `gone`: files that were not there any more at the end,
 *  and nobody saw them go. */
export type Disk = { ops: (DiskOp & { pid: number })[]; took: Us; free: [Us, number][]; gone: number[] };

/** How a number is known. */
export type Known = 'measured' | 'inferred' | 'bound';

/** What one process writes: `proc-<pid>.json` in the recording's folder. perfly compresses it afterwards, to `proc-<pid>.json.gz`. The same shape, with times in microseconds since the
 *  Unix epoch and ids that count within this file. `load.ts` joins the files. `parents` names each root's parent as "pid:index",
 *  which a child reads from the environment variable PERFLY_ROOT or the request header `x-perfly-root`. */
/** What changes the speed of the same code. `by`: the runtime, its version and flags, and `light` when the recorder was in its light mode. `settings`: the variables that change the runtime, by name. A value that can be a path or a
 *  secret is not in them. `marks` tells two such values apart, by the name of the option or variable. An older recording has only `by`, or none. */
export type Noted = { by?: string; settings?: Record<string, string>; marks?: Record<string, string> };
/** How much of the processor one process had. The numbers count from its start, in microseconds. */
export type Cores = { pid: number; ppid?: number; /** When the system started it. The recorder begins later. */ born?: Us; t: Us[]; cpu: Us[];
  /** Python: the CPU time before the recorder began to load. From there to the first row it is the recorder's own. */ before?: Us;
  /** How long its threads were ready to run and had no core, added up. Absent: the system does not tell. */ ready?: Us[];
  /** The CPU time of the children that it waited for, and of theirs. */ kids?: Us; /** CPU time on fast cores. */ fast?: Us; instructions?: number; cycles?: number };
export type ProcessFile = Omit<Recording, 'meta' | 'pauses' | 'kept' | 'recorder' | 'disk' | 'cores'> & Partial<Pick<Recording, 'recorder'>> & Noted & { cores?: Omit<Cores, 'pid'> } & { pid: number; argv: string[]; start: Us; end: Us; gaps: string[]; /** Its `disk-<pid>.json`, which `load.ts` puts here. */ disk?: DiskFile; parents: Record<Id, string>; /** Other names of a root in `parents`: a page writes one for each request, before it knows the root. */ refs?: Record<string, Id>; pauses: (Omit<Pause, 'before' | 'after'> & Partial<Pause>)[];
  /** Python: the process that started it. */ ppid?: number;
  /** Python: see `unread` of Meta. */ unread?: boolean;
  /** Each message between processes: its size and checksum, the time, and the node that sent it or waited for it. A sent one also has the number of its pipe. */
  messages?: { sent: [string, Us, Id, number][]; got: [string, Us, Id][] } };

/** One word of a shell command. */
export const quote = (w: string) => /^[\w@%+:,./-][\w@%+=:,./-]*$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`;
