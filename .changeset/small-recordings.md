---
'perfly': minor
---

A recording takes about a twelfth of the space. `perfly why` and `perfly attach` compress its files after the answer is printed, to `proc-*.json.gz`. Every command still reads the older, plain files, and `perfly pack DIR...` compresses those. An older perfly cannot read a compressed recording, and a script that reads `proc-*.json` by name must use `perfly explain DIR --json`.
