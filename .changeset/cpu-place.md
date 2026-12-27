---
'perfly': minor
---

`perfly why` says where the CPU time is, in your code, in libraries and in Node: the call tree of the whole recording, cut to the rows that matter, with the place to start. The page opens on the same rows, and `explain --json` has them as `cpu`. The first finding of a command names that place, and no longer tells you to take a CPU profile. The work of perfly itself is measured and printed apart (Node only), so it is no longer counted as own code.
