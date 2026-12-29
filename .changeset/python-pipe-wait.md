---
"perfly": minor
---

Python: a read from the pipe of a child process is a wait for that child. Before, a program that sends work to a child and reads the answers was "own code 100%". The answers of one child are one wait; several children in turn are steps that can start together.
