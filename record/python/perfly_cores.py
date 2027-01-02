"""How much of the processor this process had over time, and for how long it was ready and had no core.

macOS counts both for each process, with the time on the fast cores, the instructions and the cycles (`proc_pid_rusage`, about 1 us a call). Its
runnable time has the time on a core in it, so the rest of it is the wait for one. Elsewhere only the CPU time is read.
"""
import os
import sys
import time
from array import array

STEP = 20_000    # us between two rows
MOST = 4_000     # rows; when there are more, each second one goes and the step doubles
rows = array('q')  # time, CPU, wait for a core (-1: not known), in us
step = [STEP]
last = [0]
call = [None]
before = [0]
WIDTH = 3
USER, SYSTEM, BORN, INSTRUCTIONS, CYCLES, RUNNABLE, FAST_USER, FAST_SYSTEM = 2, 3, 10, 31, 32, 36, 38, 39  # places in rusage_info_v6, in words of 8 bytes


def counters():
    """A function that gives the counters of this process as the system has them, or None."""
    if sys.platform != 'darwin':
        return None
    import ctypes as c
    lib, out, ratio = c.PyDLL(None), (c.c_uint64 * 80)(), (c.c_uint32 * 2)()
    lib.mach_timebase_info(ratio)
    ns = ratio[0] / ratio[1]

    def read():
        if lib.proc_pid_rusage(os.getpid(), 6, out):  # macOS 13 and later
            raise OSError('proc_pid_rusage')
        return out, ns / 1000
    try:
        read()
    except (OSError, AttributeError):
        return None
    return read


def usage():
    """CPU time and the wait for a core so far, in us."""
    if call[0]:
        out, us = call[0]()
        cpu = (out[USER] + out[SYSTEM]) * us
        return int(cpu), max(0, int(out[RUNNABLE] * us - cpu))
    return time.process_time_ns() // 1000, -1


def look(t, always=False):
    """One row, when the last is old enough."""
    if not always and t - last[0] < step[0]:
        return
    last[0] = t
    rows.extend((t, *usage()))
    if len(rows) > MOST * WIDTH:
        kept = [x for i in range(0, len(rows), 2 * WIDTH) for x in rows[i:i + WIDTH]]
        rows[:] = array('q', kept)
        step[0] *= 2


def start(t, used=None):
    """Also in a process after a fork: its counters begin at 0. `used`: the CPU time before the recorder began to load."""
    del rows[:]
    step[0] = STEP
    call[0] = counters()
    look(t, True)
    before[0] = rows[1] if used is None else min(used, rows[1])


def result(t, clock_offset):
    """All of it, for the file of the process. `clock_offset`: from the clock of `perf_counter_ns` to the epoch, in ns."""
    look(t, True)
    out = {'t': list(rows[0::WIDTH]), 'cpu': list(rows[1::WIDTH]), 'before': before[0]}
    kids = os.times()
    out['kids'] = int((kids.children_user + kids.children_system) * 1e6)
    if call[0]:
        v, us = call[0]()
        out['ready'] = list(rows[2::WIDTH])
        out['born'] = int(v[BORN] * us + clock_offset / 1000)
        out['fast'] = int((v[FAST_USER] + v[FAST_SYSTEM]) * us)
        out['instructions'], out['cycles'] = v[INSTRUCTIONS], v[CYCLES]
    return out
