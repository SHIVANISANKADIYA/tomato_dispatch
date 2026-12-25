import asyncio
import subprocess
import time

from conftest import free_port

from app.redis import Redis


def test_reconnects_after_dropped_connection(tmp_path):
    port = free_port()
    proc = subprocess.Popen(["redis-server", "--port", str(port), "--save", "", "--dir", str(tmp_path)],
                            stdout=subprocess.DEVNULL)
    time.sleep(0.5)

    async def scenario():
        r = Redis(f"redis://127.0.0.1:{port}/0")
        await r.cmd("PING")
        r.free[0][1].transport.abort()  # simulate the server dropping an idle connection
        await asyncio.sleep(0.1)
        assert await r.cmd("PING") == "PONG"
        await r.close()

    try:
        asyncio.run(scenario())
    finally:
        proc.terminate()
        proc.wait(5)
