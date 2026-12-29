---
"perfly": minor
---

Run `perfly cpu DIR` to see all sampled functions by inclusive CPU time, including self time, WebAssembly time and the top caller. Use `--json` for microseconds and full paths. The inspector and CLI share the calculation. Anonymous callbacks on different lines stay separate even when they have the same inferred label.
