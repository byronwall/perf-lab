---
'perfly': minor
---

`perfly why` prints its answer as soon as the program has ended.

- A command that ends by itself takes no heap snapshot. Add `--heap` to see which variables keep memory. A server that you or perfly stops still has one, and so does `attach`; its lines come after the findings.
- `why` and `attach` write no `page.html`. They print the command that makes it. `--page` or `--open` writes it at once.
- A new recording into the same folder removes the page of the older one.
