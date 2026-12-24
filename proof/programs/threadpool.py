"""8 tasks of 40 ms on N threads."""
import sys
import time
from concurrent.futures import ThreadPoolExecutor

from lib import job

with ThreadPoolExecutor(max_workers=int(sys.argv[1])) as pool, job('batch'):
    for f in [pool.submit(time.sleep, .04) for _ in range(8)]:
        f.result()
