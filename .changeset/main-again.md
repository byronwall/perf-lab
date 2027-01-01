---
"perfly": minor
---

Python: a finding now says when new processes load the main file of their parent again before their work. `multiprocessing` does this with the start methods `spawn` and `forkserver`. The finding names the file, says how many processes loaded it and what that cost, and which lines took most of it.

A worker process that waits for input from another process no longer gets a finding that offers to save that wait while its parent waits for another process that works. A process that waits for processes that it started now gets a finding that says what those did, and that offers only the time in which none of them worked.
