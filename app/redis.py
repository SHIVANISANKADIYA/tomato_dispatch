"""Small asyncio Redis (RESP2) client with a connection pool. Supports redis:// and rediss://."""
import asyncio
import ssl
from urllib.parse import unquote, urlparse


class RedisError(Exception):
    pass


def _encode(args):
    out = [b"*%d\r\n" % len(args)]
    for a in args:
        b = a if isinstance(a, bytes) else str(a).encode()
        out.append(b"$%d\r\n%s\r\n" % (len(b), b))
    return b"".join(out)


async def _read(reader):
    line = await reader.readline()
    if not line.endswith(b"\r\n"):
        raise ConnectionError("redis connection closed")
    kind, rest = line[:1], line[1:-2]
    if kind == b"+":
        return rest.decode()
    if kind == b"-":
        return RedisError(rest.decode())
    if kind == b":":
        return int(rest)
    if kind == b"$":
        n = int(rest)
        return None if n < 0 else (await reader.readexactly(n + 2))[:-2].decode()
    if kind == b"*":
        n = int(rest)
        return None if n < 0 else [await _read(reader) for _ in range(n)]
    raise ConnectionError("bad redis reply")


class Redis:
    def __init__(self, url, size=20):
        self.url = urlparse(url)
        self.free = []
        self.slots = asyncio.Semaphore(size)

    async def _connect(self):
        u = self.url
        ctx = ssl.create_default_context() if u.scheme == "rediss" else None
        conn = await asyncio.open_connection(u.hostname, u.port or 6379, ssl=ctx)
        setup = []
        if u.password:
            setup.append(("AUTH", unquote(u.username or "default"), unquote(u.password)))
        db = (u.path or "").lstrip("/")
        if db and db != "0":
            setup.append(("SELECT", db))
        if setup:
            await self._send(conn, setup)
        return conn

    async def _send(self, conn, commands):
        reader, writer = conn
        writer.write(b"".join(_encode(c) for c in commands))
        await writer.drain()
        replies = [await _read(reader) for _ in commands]
        for r in replies:
            if isinstance(r, RedisError):
                raise r
        return replies

    async def pipeline(self, *commands):
        async with self.slots:
            while True:
                reused = bool(self.free)
                conn = self.free.pop() if reused else await self._connect()
                ok = False
                try:
                    replies = await self._send(conn, commands)
                    ok = True
                    return replies
                except RedisError:
                    ok = True  # protocol is still in sync
                    raise
                except (ConnectionError, asyncio.IncompleteReadError):
                    if not reused:
                        raise
                    # A pooled connection went stale while idle: try the next or a new one.
                finally:
                    if ok:
                        self.free.append(conn)
                    else:
                        conn[1].close()

    async def cmd(self, *args):
        return (await self.pipeline(args))[0]

    async def close(self):
        for _, writer in self.free:
            writer.close()
        self.free.clear()
