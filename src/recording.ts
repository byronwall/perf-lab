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
  /** When the recorder's own work took the thread, from samples. It is in no sample above. Only the recorder for Node tells it: see `Meta.apart`. Sorted by thread, then t. */
  recorder: Omit<Sample, 'stack'>[];
  /** Sorted by thread, then t. */
  memory: Memory[];
  /** What made objects on the heap, over the whole recording. Sampled, so the bytes are an estimate. */
  allocs: Alloc[];
  /** What was on the heap at the end, for each process that has a snapshot. */
  kept: Kept[];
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
  /** For each process: its program, and what it noted. */
  noted?: ({ of: string } & Noted)[];
  /** What the recorder could not see: dropped events, a process without a recorder, a library it does not know. */
  gaps: string[];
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
export type Pause = { thread: Id; kind: 'gc' | 'gil'; t0: Us; t1: Us; detail: string; /** Bytes on the heap at its start and its end. -1: not known. */ before: number; after: number };
/** A named part, from the SDK or from a library the recorder knows. */
export type Span = { atEnd?: boolean; name: string; root: Id; parent: Id; node: Id; t0: Us; t1: Us; attrs: Record<string, string | number>; /** Where the call was made. The recorder for Node has it. */ stack?: Id; /** For a call that the recorder timed: when it gave control back to the code that made it. */ back?: Us };
export type Frame = { name: string; file: string; line: number; kind: 'own' | 'lib' | 'sys'; /** Where the function begins, when the recorder knows it. `line` can be one that ran: always for a lambda or a generator expression of Python, and for a step of Node. */ def?: number; /** Only in the file of a process: it finds the place in a source map. */ col?: number };
export type Sample = { thread: Id; t: Us; us: Us; stack: Id };

/** Bytes at one moment. `rss`: what the whole process has in RAM. `heap`: what the objects of this thread take. `buffers`: what they keep outside of the heap. -1: not known. */
export type Memory = { thread: Id; t: Us; rss: number; heap: number; buffers: number; /** What V8 took from the system for that heap, also where no object is now. */ held?: number };
export type Alloc = { stack: Id; bytes: number };

/** What one process had on its heap at the end, from a snapshot: counts, sizes and names of variables, and never a value of the program.
 *  Each byte counts once, so `total` is the sum of `bytes` in `variables`, of `smaller.bytes`, and of the four rests. */
export type Kept = {
  pid: number; /** When the process ended, and the snapshot was taken. */ end: Us;
  /** All bytes of the snapshot, and the part of them outside of the heap: buffers, and texts that are not on it. */ total: number; outside: number;
  /** The largest first. */ variables: Variable[]; smaller: { n: number; bytes: number };
  rest: { /** Kept by no variable that has a name, such as a local variable of a function that waits. */ unnamed: number; /** Functions, compiled code, source text and the engine's tables. */ code: number; /** What the variables of Node itself keep. */ node: number; /** What only perfly keeps. */ recorder: number };
};
/** All variables that one declaration made, such as four caches from four calls of one function. */
export type Variable = {
  name: string; file: string; /** 0: not found in the file. */ line: number; /** How many there are. */ times: number;
  /** What counts for it: all that it reaches, except what a variable that reaches more has. */ bytes: number;
  /** What goes when only these let go, which is less when others keep the same data. */ frees: number;
  /** Of the largest of them: such as Map or the name of a class, its bytes, and its entries when they can be counted. */ largest: { what: string; bytes: number; entries?: number; /** How the entries are known: Node does not show small whole numbers. */ sure?: 'exact' | 'least' | 'most' };
  inside: { kind: 'text' | 'objects' | 'lists' | 'numbers' | 'buffers'; n: number; bytes: number }[];
  /** Bytes of texts that are there more than once, without the first of each. `alike`: only their size and their first 1,024 letters are known to be equal. */ copies: number; alike: number;
  /** Who else reaches how much of the same data. */ also: { name: string; file: string; line: number; bytes: number }[];
  /** Lines that put something in it. */ adds: number[];
};

/** What the reader of a snapshot writes: `heap-<pid>.json`. `failed`: why there are no sums. */
export type HeapFile = { kept: Omit<Kept, 'end'> } | { failed: string };

/** How a number is known. */
export type Known = 'measured' | 'inferred' | 'bound';

/** What one process writes: `proc-<pid>.json` in the recording's folder. perfly compresses it afterwards, to `proc-<pid>.json.gz`. The same shape, with times in microseconds since the
 *  Unix epoch and ids that count within this file. `load.ts` joins the files. `parents` names each root's parent as "pid:index",
 *  which a child reads from the environment variable PERFLY_ROOT or the request header `x-perfly-root`. */
/** What changes the speed of the same code. `by`: the runtime, its version and flags, and `light` when the recorder was in its light mode. `settings`: the variables that change the runtime, by name. A value that can be a path or a
 *  secret is not in them. `marks` tells two such values apart, by the name of the option or variable. An older recording has only `by`, or none. */
export type Noted = { by?: string; settings?: Record<string, string>; marks?: Record<string, string> };
export type ProcessFile = Omit<Recording, 'meta' | 'pauses' | 'kept' | 'recorder'> & Partial<Pick<Recording, 'recorder'>> & Noted & { pid: number; argv: string[]; start: Us; end: Us; gaps: string[]; parents: Record<Id, string>; /** Other names of a root in `parents`: a page writes one for each request, before it knows the root. */ refs?: Record<string, Id>; pauses: (Omit<Pause, 'before' | 'after'> & Partial<Pause>)[];
  /** Each message between processes: its size and checksum, the time, and the node that sent it or waited for it. A sent one also has the number of its pipe. */
  messages?: { sent: [string, Us, Id, number][]; got: [string, Us, Id][] } };

/** One word of a shell command. */
export const quote = (w: string) => /^[\w@%+:,./-][\w@%+=:,./-]*$/.test(w) ? w : `'${w.replaceAll("'", `'\\''`)}'`;
