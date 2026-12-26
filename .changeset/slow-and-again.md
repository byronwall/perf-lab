---
'perfly': minor
---

`perfly slow DIR NAME` says why the slowest 5% of a kind are slow, and says so when no cause sets them apart. "Asked again" lists the files, commands and queries that one request asks for many times when the answer was the same: the file did not change on the disk, or the command had the same arguments, folder, environment and input, and `perfly compare` says which of them a change made fewer or more. Statements of `node:sqlite` are recorded now, and so is each call of `fs` that changes a file.
