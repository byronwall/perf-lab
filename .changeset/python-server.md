---
"perfly": patch
---

Python: the server process that `multiprocessing` starts other processes from is now in the recording, up to the time when its imports are done. It is the default on Linux from Python 3.14 on, and it imports the program once more for its children. Before, that time was missing. A wait of the program for that server now says so, in place of "a message from another process".
