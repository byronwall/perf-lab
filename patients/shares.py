"""Work with known shares of the CPU. Each part is timed by the CPU clock of the thread, and the truth is printed at the end as JSON.
`loops` is plain Python. `holds` is one long call in C that keeps the GIL. `small` is many small functions. `lets_go` is many short calls that
let the GIL go, and each is a chance for another thread: a sampler that waits for the GIL sees them far too often."""
import json
import os
import random
import sys
import time

price = random.Random(1).random
shelf = [price() for _ in range(12_000)]
spent = {}


def loops():
    total = 0
    for i in range(40_000):
        total += i * i % 7
    return total


def holds():
    for _ in range(2):
        sorted(shelf)


def small(depth=20):
    return depth if depth < 2 else small(depth - 1) + small(depth - 2)


def lets_go():
    for _ in range(400):
        os.urandom(16)


def timed(part):
    t = time.thread_time()
    part()
    spent[part.__name__] = spent.get(part.__name__, 0) + time.thread_time() - t


if __name__ == '__main__':
    end = time.thread_time() + float(sys.argv[1])
    while time.thread_time() < end:
        for part in (loops, holds, small, lets_go):
            timed(part)
    print(json.dumps({name: s / sum(spent.values()) for name, s in spent.items()}))
