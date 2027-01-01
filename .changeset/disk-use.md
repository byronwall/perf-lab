---
"perfly": minor
---

`perfly why` says how much disk a Node or Python command took at its peak and how much is left at the end, beside its CPU and memory. It names the process and the line that wrote, with files, bytes, and bytes deleted again, and the folders that held the most. It says how much of it was copies of other files, which a copy-on-write copy would not take. A clone counts for what only it holds, not for its full size. Programs without a recorder, such as `cp` and `rm`, count for the line that started them.
