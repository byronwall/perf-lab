"""6 handlers at one time. Each sleeps N seconds inside a semaphore with room for 2."""
import asyncio
import sys

from lib import job


async def main():
    gate = asyncio.Semaphore(2)

    async def handle():
        with job('handle'):
            async with gate:
                await asyncio.sleep(float(sys.argv[1]))
    await asyncio.gather(*(handle() for _ in range(6)))

asyncio.run(main())
