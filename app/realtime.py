"""In-process pub/sub for SSE subscribers."""
import asyncio
from collections import defaultdict

_subs = defaultdict(set)


def subscribe(order_id):
    q = asyncio.Queue(maxsize=100)
    _subs[order_id].add(q)
    return q


def unsubscribe(order_id, q):
    _subs[order_id].discard(q)
    if not _subs[order_id]:
        del _subs[order_id]


def publish(order_id, event, data):
    for q in list(_subs.get(order_id, ())):
        if q.full():
            q.get_nowait()  # slow client: drop the oldest update
        q.put_nowait((event, data))


def watched(order_id):
    return order_id in _subs
