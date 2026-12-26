---
'perfly': minor
---

`perfly compare` shows what two recordings measured, and no longer says faster or slower: the median and how it changed, an estimate of what the machine alone can move, the calls of each request, and how the requests came. It also lists what else was not the same, such as the command, the runtime and its flags, `NODE_OPTIONS`, the load and the answers. It does not say why a time changed. Requests that failed or did not end are counted and named. `--json` gives the same as JSON. A recording now holds the runtime with its flags and settings, but no value that can be a path or a secret, and how long a piece of work that makes objects takes. A Python recording with a sample that has no stack no longer stops every command. `perfly picture` draws a finding, or before and after, as PNG and SVG.
