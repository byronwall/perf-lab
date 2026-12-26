---
'perfly': minor
---

`perfly why --native` records a native program on macOS: its stacks, and what each thread waits for. A wait whose cause is not certain says `[inferred]`. The program runs as it does without the recorder, also when it closes its descriptors, waits for a signal, forks, or is built for Intel.
