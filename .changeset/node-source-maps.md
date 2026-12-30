---
"perfly": minor
---

A bundled Node command shows the files, lines and names of its source, when the bundle has a source map. perfly finds the places when it first reads a recording and keeps them in its folder, so a later build does not change them. Two functions with one name in one file are now two rows, also with no map. Code of a library inside a bundle counts as the library's.
