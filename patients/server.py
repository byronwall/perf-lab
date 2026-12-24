"""A stock asyncio server with planted faults: the Python twin of server.mjs, standard library only.
It must never import anything from this repository. Every route's true cause is in truth-python.json."""
import asyncio
import hashlib
import math
import os
import signal
import threading
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor

sleep = asyncio.sleep


def burn(s):
    end, x = time.perf_counter() + s, 0.0
    while time.perf_counter() < end:
        x += math.sqrt(x + 1)
    return x


class Conn:
    pass


ledger = asyncio.Lock()
db = asyncio.Queue()
for _ in range(2):
    db.put_nowait(Conn())
gate = asyncio.Semaphore(2)
hashers = ThreadPoolExecutor(4, thread_name_prefix='hashers')
stock = threading.Lock()
shared = None
workers = None


async def query(s):
    conn = await db.get()
    try:
        await sleep(s)
    finally:
        db.put_nowait(conn)


async def fetch_rates():
    global shared
    await sleep(.09)
    shared = None


def rates():
    global shared
    shared = shared or asyncio.ensure_future(fetch_rates())
    return shared


async def load_user(): await sleep(.03)
async def load_orders(): await sleep(.05)
async def load_prices(): await sleep(.04)
async def slow_shard(): await sleep(.1)
def build_report(s): return burn(s)
def get_prices_sync(): time.sleep(.08)  # what requests.get does to a loop
def derive(): return hashlib.pbkdf2_hmac('sha512', b'pw', b'salt', 200_000)
def crunch(s): return burn(s)


def count_stock():
    with stock:
        time.sleep(.04)


async def clean(): await sleep(.02)
async def serial(): await load_user(); await load_orders(); await load_prices()
async def fanout(): await asyncio.gather(sleep(.01), sleep(.015), slow_shard(), sleep(.012))
async def race(): await asyncio.wait([asyncio.ensure_future(sleep(.03)), asyncio.ensure_future(sleep(.2))], return_when=asyncio.FIRST_COMPLETED)
async def hog(): build_report(.12)
async def victim(): await sleep(.01)


async def lock():
    async with ledger:
        await sleep(.04)


async def pool(): await query(.05)


async def semaphore():
    async with gate:
        await sleep(.05)


async def share(): await rates()


async def threads():
    loop = asyncio.get_running_loop()
    await asyncio.gather(*(loop.run_in_executor(hashers, derive) for _ in range(8)))


async def child():
    p = await asyncio.create_subprocess_exec('/bin/sleep', '0.08')
    await p.wait()


async def chain():
    for _ in range(20):
        await sleep(0)
        burn(.004)


async def syncsleep(): get_prices_sync()
async def threadlock(): await asyncio.to_thread(count_stock)
async def procpool(): await asyncio.get_running_loop().run_in_executor(workers, crunch, .06)

routes = {'clean': clean, 'serial': serial, 'fanout': fanout, 'race': race, 'hog': hog, 'victim': victim, 'lock': lock, 'pool': pool,
          'semaphore': semaphore, 'shared': share, 'threads': threads, 'child': child, 'chain': chain, 'syncsleep': syncsleep,
          'threadlock': threadlock, 'procpool': procpool}


async def handle(reader, writer):
    head = await reader.readuntil(b'\r\n\r\n')
    route, status = routes.get(head.split(b' ', 2)[1].decode()[1:]), '404 Not Found'
    if route:
        try:
            await route()
            status = '200 OK'
        except Exception as e:
            print(repr(e), flush=True)
            status = '500 Error'
    writer.write(f'HTTP/1.1 {status}\r\nContent-Length: 3\r\nConnection: close\r\n\r\nok\n'.encode())
    writer.close()


async def main():
    global workers
    with ProcessPoolExecutor(1) as workers:
        workers.submit(crunch, 0).result()  # start the worker process now, not in the first request
        server = await asyncio.start_server(handle, '127.0.0.1', int(os.environ.get('PORT', 0)))
        stop = asyncio.Event()
        asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stop.set)
        print(f'listening {server.sockets[0].getsockname()[1]}', flush=True)
        await stop.wait()
        server.close()


if __name__ == '__main__':
    asyncio.run(main())
