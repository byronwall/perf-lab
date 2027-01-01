"""Takes disk in known amounts. `python disk.py SHELF WORK`: SHELF is a folder that was there before, and WORK is an empty one.
Each child copies the shelf and writes a draft of 6 MB that it deletes. The parent copies the shelf with `cp`, in full and as a clone, and deletes
the copy of the first child. What is left: one copy of the child, one of `cp`, the clone, and a list of 1 MB. The truth is in test/disk.test.ts."""
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

MB = 1 << 20


def copy_shelf(shelf, to):
    shutil.copytree(shelf, to)


def write_draft(path):
    with open(path, 'wb') as f:
        for _ in range(6):
            f.write(os.urandom(MB))


def child(shelf, work, n):
    copy_shelf(shelf, work / f'child-{n}')
    draft = work / f'draft-{n}'
    write_draft(draft)
    time.sleep(0.15)
    draft.unlink()


def write_list(path):
    path.write_bytes(os.urandom(MB))


def main(shelf, work):
    for n in range(2):
        subprocess.run([sys.executable, __file__, shelf, work, str(n)], check=True)
    subprocess.run(['cp', '-R', shelf, work / 'whole'], check=True)
    subprocess.run(['cp', '-cR' if sys.platform == 'darwin' else '-R', shelf, work / 'clone'], check=True)
    write_list(work / 'list')
    time.sleep(0.15)
    shutil.rmtree(work / 'child-0')
    time.sleep(0.15)


if __name__ == '__main__':
    shelf, work = Path(sys.argv[1]), Path(sys.argv[2])
    child(shelf, work, int(sys.argv[3])) if len(sys.argv) > 3 else main(shelf, work)
