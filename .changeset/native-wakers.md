---
"perfly": minor
---

`why --native` knows which thread ended a wait. When main waits for a lock, a condition, a semaphore, a dispatch queue or group, a pool thread or a Swift task, the path goes on through the thread that did the work, and the finding names that function and says how long main waited while it ran.
