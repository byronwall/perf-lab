"""Five children of the same kind, two at once. Each imports `catalog` (0.2 s of CPU) and reads the same prices again (0.1 s), runs the same command twice,
and then has work of its own (0.05 s for the first, up to 0.25 s for the last). So most of what they do could be done once.
`python children.py fork`: one process imports and reads the prices, and then forks for each job."""
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

JOBS = 5


def compute(seconds):
    end = time.process_time() + seconds
    while time.process_time() < end:
        pass


def read_prices():
    compute(0.1)


def add_up(job):
    compute(0.05 * (job + 1))


def prepare():
    import catalog  # noqa: F401
    read_prices()


def child(job):
    prepare()
    for _ in range(2):
        subprocess.run(['/bin/echo', 'which shop'], stdout=subprocess.DEVNULL, check=True)
    add_up(job)


if __name__ == '__main__':
    if sys.argv[1:2] == ['job']:
        child(int(sys.argv[2]))
    elif sys.argv[1:2] == ['fork']:
        prepare()
        for job in range(JOBS):
            pid = os.fork()
            if not pid:
                add_up(job)
                sys.exit()
            os.waitpid(pid, 0)
    else:
        with ThreadPoolExecutor(2) as pool:
            list(pool.map(lambda job: subprocess.run([sys.executable, __file__, 'job', str(job)], check=True), range(JOBS)))
