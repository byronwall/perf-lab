---
"perfly": patch
---

A named job in a program run with `node -e` no longer loses the whole recording. A sample that holds only the recorder's own code no longer stops `perfly why` and `perfly explain` with "st is not iterable"; this happened in some Python recordings.
