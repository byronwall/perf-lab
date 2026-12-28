---
'perfly': minor
---

`perfly why --url` explains a page that works in web workers.

- Each worker is a thread with its functions, also one that the page stops. Messages link its work to the click that asked for it.
- What caused what comes from Chrome's trace, for all kinds of async work, such as IndexedDB, `postTask` and dynamic imports. Before, only the calls that perfly patched had a cause.
- One press of the button or of a key is one action, with all its events.
- A new finding says when jobs are shared badly between the workers, and which job is the longest.
- An action ends when the page and all workers are quiet. Before, perfly saw no work outside the page's own thread, and a click could read as a few milliseconds.
- Names, files and lines come from source maps, also for a worker made from text.
- `--do 'type CSS => TEXT'`, `press KEY`, `upload CSS => FILE` and `wait CSS` drive a whole flow, mixed with `--click`. `text=Save` finds an element by its words. A recording does not keep the text that was typed.
