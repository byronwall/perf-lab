---
"perfly": patch
---

The CPU shares of Python functions are true now. Before, a call that lets other threads go on, such as `os.urandom` or a read of a file, got the time of the code around it: one with 12% of the CPU could show all of it, and a long sort with 45% none. This was so in each recording of a Python program, so make those again before you trust their CPU table, or a finding that names a Python function. Wall times, waits, memory and the CPU of a whole process were right. When more than one thread of a program uses the CPU at the same time, some of this error is still there, and the recording says so. The shares are also rough on a machine with far more work than cores, and perfly now says that in place of "Shares hold". A function that calls itself no longer loses its row in the CPU table of a Node or Python program.
