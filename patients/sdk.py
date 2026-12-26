import asyncio, threading, time, queue, perfly as pf
lock = pf.named(threading.Lock(), 'price cache'); q = queue.Queue()
def worker():
    while True:
        job = q.get()
        if job is None: return
        job()
def burn(ms):
    t = time.perf_counter()
    while (time.perf_counter() - t) * 1000 < ms: pass
async def page(n, sem):
    with pf.root('page', n=n):
        async with sem: await asyncio.sleep(.03)
        with pf.span('render'): burn(8)
        pf.note(cache='miss')
        run, done, loop = pf.handoff(), asyncio.Event(), asyncio.get_running_loop()
        q.put(lambda: run(lambda: (burn(20), loop.call_soon_threadsafe(done.set))))
        await done.wait()
        pf.usable(); await asyncio.sleep(.2)
async def main():
    sem = pf.named(asyncio.Semaphore(1), 'sessions')
    await asyncio.gather(*(page(i, sem) for i in range(3)))
def hold():
    with lock: time.sleep(.05)
threading.Thread(target=worker).start(); asyncio.run(main()); q.put(None)
t = threading.Thread(target=hold); t.start(); time.sleep(.01)
with pf.root('nightly'):
    with lock: pass
print('ok', pf.recording())
