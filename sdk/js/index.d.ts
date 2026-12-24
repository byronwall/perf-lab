/** Names what only you know. Without a recorder every call runs your code and does nothing else, so it can stay in the program. */
type Facts = Record<string, string | number | boolean | undefined>;

/** A named part. Its time, waits and saving show under this name in place of a file and line. */
export function span<T>(name: string, fn: () => T): T;
export function span<T>(name: string, facts: Facts, fn: () => T): T;

/** One thing somebody waits for that is not an HTTP request: a job, a message, a click, a build step. */
export function root<T>(name: string, fn: () => T): T;
export function root<T>(name: string, facts: Facts, fn: () => T): T;

/** Facts about this request, such as `{ cache: 'miss', rows: 1204 }`. They explain why the slow ones differ. */
export function note(facts: Facts): void;

/** The result is usable now. What follows in this request no longer counts as waiting. */
export function usable(): void;

/** A lock (1) or a pool of your own. `hold` gets a place, runs, and gives it back. The recorder then knows who held it. */
export function resource(name: string, capacity?: number): {
  hold<T>(fn: () => T | Promise<T>): Promise<T>;
  /** For a lock or pool you already have: say when you ask, when you get it, and when you let go. */
  ask(): { got(): void; done(): void };
};

/** Work that waits in a queue of your own. Call it where the work is added. The function it returns runs the work later, for the request that added it. */
export function handoff(): <T>(fn: () => T) => T;

/** True while a recorder is loaded. */
export function recording(): boolean;
