"""A known use of the cores. First `prepare` runs alone. Then PLACES workers go through JOBS jobs. Each job is a process that computes, and then sleeps
for as long as it computed, so each place is busy half of the time. At the end the truth is printed as JSON: the CPU time of all of it, from the system.
`python cores.py crowd N`: N jobs at once that do not sleep, for more jobs than cores."""
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

PLACES, JOBS = 3, 6


def compute(seconds):
    end, n = time.process_time() + seconds, 0
    while time.process_time() < end:
        n += sum(i * i for i in range(2_000))
    return n


def prepare():
    compute(0.5)


def job(sleeps):
    t = time.perf_counter()
    compute(0.3)
    if sleeps:
        time.sleep(time.perf_counter() - t)


def crew(places, jobs, sleeps):
    with ThreadPoolExecutor(places) as pool:
        list(pool.map(lambda _: subprocess.run([sys.executable, __file__, 'job', sleeps], check=True), range(jobs)))


if __name__ == '__main__':
    kind = sys.argv[1] if len(sys.argv) > 1 else ''
    if kind == 'job':
        job(sys.argv[2])
    elif kind == 'crowd':
        crew(int(sys.argv[2]), int(sys.argv[2]), '')
    else:
        prepare()
        crew(PLACES, JOBS, 'sleeps')
    if kind != 'job':
        t = os.times()
        print(json.dumps({'cpu': t.user + t.system + t.children_user + t.children_system}))
