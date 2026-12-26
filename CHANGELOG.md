# perfly

## 0.1.3

### Patch Changes

- 4e75577: A named job in a program run with `node -e` no longer loses the whole recording. A sample that holds only the recorder's own code no longer stops `perfly why` and `perfly explain` with "st is not iterable"; this happened in some Python recordings.

## 0.1.2

### Patch Changes

- c66e2e2: The page shows predictions again when you open it from disk in Chrome. Before, it said "This browser does not run the replay."

## 0.1.1

### Patch Changes

- e470634: The README says how to run perfly with `npx perfly`, without a clone.

## 0.1.0

The first public release.

- `perfly why` records a Node or Python program, or a page in Chrome, and says what each request, click or command waited for.
- `perfly attach` records a Node server that already runs.
- `perfly explain`, `root`, `compare` and `page` read a recording. `page` writes it as one HTML file.
- SDKs for JavaScript (`perfly/sdk`) and Python (`sdk/python/perfly.py`) name parts, jobs, locks and queues.
