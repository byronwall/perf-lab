# How many repeated calls would fit in a small cache?

origin: repo-reading-brief  
source edition: [December 31, 2026 · What happens between repeats?](https://chatgpt.com/space/page_aef6db696e508191aa9ef80133370fc2) (private reading room)  
topic ID: perfly.bounded-entry-reuse-distance.v1

Research proposal only. No recorder changes, new flags, or application benchmarks.

## Decision

Should `perfly repeats` distinguish a frequently repeated input from a recently repeated one? Start with an offline oracle. Only explore a recorder change if the extra signal changes a decision and stays inside the existing observation budget.

## Evidence and constraint

At [9de2ddee](https://github.com/byronwall/perfly/blob/9de2ddee42396c0ee13147c75d1798e74d41a157/record/repeats.mjs), the breakpoint condition compares a receiver and arguments, then uses a per-function Set to count previously encountered keys. The exit report emits aggregate counts per process/thread, not an ordered log. That is a good privacy property. Existing recordings cannot reconstruct intervening distinct calls. Do not impute a curve from `again`.

[PR #52](https://github.com/byronwall/perfly/pull/52) establishes a concrete motivating workload: 24 calls, 20 repeats. Its observed speedup with a memoized variant is evidence about that example only. [The replay test](https://github.com/byronwall/perfly/blob/9de2ddee42396c0ee13147c75d1798e74d41a157/test/repeats.test.ts) checks known repeats, avoids touching getters and checks that both runs did the work. Keep these safeguards. Never automatically replay a real side-effecting command to collect more detail.

## Borrow the metric, not the extrapolation

Ding and Zhong, [Predicting Whole-Program Locality through Reuse Distance Analysis](https://www.cs.rochester.edu/~cding/Documents/Publications/pldi03.pdf), PLDI, June 2003, study distinct memory references between uses and prediction across input sizes. Substitute the existing comparable call key for a memory reference. Use one run only. For a fully associative least-recently-used cache of K equal-size entries, a repeat with fewer than K intervening distinct keys would find its key resident. This is a model of entry order. It does not prove result availability, correctness, output size or time saved.

## Experiment 1: disprove the aggregate-only answer

Use synthetic labels only. Reference oracle: run separate empty LRU caches of capacities 1, 2 and 4. Count on lookup before refreshing recency. Expected counts below are derived, not measured.

| Trace | Again | K=1 | K=2 | K=4 |
| --- | ---: | ---: | ---: | ---: |
| A six times, then B, C, D six times each | 20 | 20 | 20 | 20 |
| ABCD repeated six times | 20 | 0 | 0 | 20 |
| ABBBA | 3 | 2 | 3 | 3 |
| ABCDEA | 1 | 0 | 0 | 0 |

Compare with a single bounded most-recent-first list of four keys. On a known key at zero-based position d, count a hit for each K greater than d. Move it to the front, truncating to four. Absent from this list means outside the window or cold; the current Set still owns the distinction. The list adds bounded space, but does not bound that Set. Check every sequence of length zero through seven over five labels (97,656 cases). Require agreement for every capacity, monotonic hits with capacity and hits ≤ again. Test independent worker streams before summing counts: two workers each seeing A once must produce zero hits.

## Experiment 2: establish when to withhold the answer

- A, unreadable, A: skipping the middle call could manufacture a capacity-one hit. Suppress complete-run estimates on unread, stopped, short or missing instrumentation. Do not infer that a prefix represents later calls.
- Nested or overlapping identical arguments: the first result may still be pending. Entry order cannot tell a cache hit from an opportunity to coalesce concurrent work. Never relabel an opportunity as realized savings.
- Keep the original comparison semantics, including their limits. Repeat a mutable receiver, equal-content buffers with different offsets, and a function reading a changing global. These are controls against claiming semantic equivalence. No new getter evaluation, serialization or persisted keys.
- Preserve process/thread and function boundaries. Report only aggregate hit counts. Avoid multiplying the existing repeat-time estimate by a hit fraction: expensive misses and cheap hits need not have equal cost.

## Review gate for a later implementation

First compare the oracle with the bounded list. Then, on disposable Node commands only, alternate the existing observer and an experimental observer on clustered, cyclic and nearly unique traces. Record Node version, baseline and replay durations, comparable calls, per-function observation time, stop reasons, output equality and serialized report size. Do not use instrumented duration as a speedup claim. More stop events or fewer comparable functions on the same fixture are grounds to reject the added work even when the arithmetic is right.

Ask a reviewer to choose between one entry, four entries and no recommendation on the paired traces with and without the proposed counts. Include a case where answers are too large to retain and a case where the function is impure. If the new presentation encourages caching those, change the language or keep it research-only. Prefer “prior keys within the last K distinct inputs” to “cache this function.” No change to the default ranking proposed.
