"""Dispatch: READY orders go on a Redis queue; workers make one offer at a time.

No double assignment: offering and accepting each run in one write transaction that
re-checks order state and rider load, and a partial unique index allows only one
live offer per order. The DB, not the queue, is the truth: a reconciler re-queues
any READY order that has no rider and no live offer (lost job, restart, no riders)."""
import asyncio
import logging
import time

from . import db, geo, locations, orders, realtime
from .auth import new_id
from .config import settings
from .errors import ApiError

log = logging.getLogger("dispatch")
QUEUE = "dispatch:queue"


async def enqueue(redis, order_id):
    await redis.cmd("LPUSH", QUEUE, order_id)


def load(rider_id):
    """Assigned active orders plus offers still awaiting an answer."""
    assigned = db.one("SELECT COUNT(*) c FROM orders WHERE rider_id=? AND status NOT IN ('DELIVERED','CANCELLED')",
                      rider_id)["c"]
    pending = db.one("SELECT COUNT(*) c FROM offers WHERE rider_id=? AND status='pending'", rider_id)["c"]
    return assigned + pending


def _needs_rider(order_id):
    o = db.one("SELECT * FROM orders WHERE id=?", order_id)
    if not o or o["status"] != "READY" or o["rider_id"]:
        return None
    if db.one("SELECT 1 FROM offers WHERE order_id=? AND status='pending'", order_id):
        return None
    return o


def _batch_first(o, candidates):
    """Prefer a rider already collecting from this restaurant for a nearby drop."""
    mates = {r["rider_id"]: (r["drop_lat"], r["drop_lng"]) for r in db.all_(
        "SELECT rider_id,drop_lat,drop_lng FROM orders WHERE restaurant_id=? AND status='READY' "
        "AND rider_id IS NOT NULL", o["restaurant_id"])}
    drop = (o["drop_lat"], o["drop_lng"])
    return sorted(candidates, key=lambda c: not (c[0] in mates and geo.km(mates[c[0]], drop) <= 1.5))


async def dispatch(redis, order_id):
    o = _needs_rider(order_id)
    if not o:
        return None
    r = db.one("SELECT lat,lng FROM users WHERE id=?", o["restaurant_id"])
    candidates = await locations.nearest(redis, r["lat"], r["lng"])
    # No awaits from here to the commit.
    with db.tx():
        o = _needs_rider(order_id)  # state may have changed during the await
        if not o:
            return None
        tried = {x["rider_id"] for x in db.all_("SELECT rider_id FROM offers WHERE order_id=?", order_id)}
        if settings.batching:
            candidates = _batch_first(o, candidates)

        def free(rider_id):
            u = db.one("SELECT capacity FROM users WHERE id=? AND role='rider'", rider_id)
            return u is not None and load(rider_id) < u["capacity"]

        chosen = next((c for c, _ in candidates if c not in tried and free(c)), None)
        if not chosen:
            # Everyone nearby has had a turn: allow a new round after one timeout.
            cutoff = time.time() - settings.offer_timeout
            chosen = next((c for c, _ in candidates if free(c) and not db.one(
                "SELECT 1 FROM offers WHERE order_id=? AND rider_id=? AND expires_at>?",
                order_id, c, cutoff)), None)
        if not chosen:
            return None
        offer_id, now = new_id("off"), time.time()
        db.run("INSERT INTO offers VALUES(?,?,?,'pending',?,?)",
               offer_id, order_id, chosen, now, now + settings.offer_timeout)
        orders.log(order_id, "OFFERED")
    return offer_id


def accept(rider_id, offer_id):
    error = None
    with db.tx():
        offer = db.one("SELECT * FROM offers WHERE id=? AND rider_id=?", offer_id, rider_id)
        if not offer:
            raise ApiError(404, "NOT_FOUND", "Offer not found")
        order_id = offer["order_id"]
        o = orders.get(order_id)
        if offer["status"] == "accepted":
            return o, False  # idempotent retry
        if offer["status"] == "expired" or (offer["status"] == "pending" and time.time() > offer["expires_at"]):
            db.run("UPDATE offers SET status='expired' WHERE id=?", offer_id)
            error = ApiError(409, "OFFER_EXPIRED", "The offer timed out and has moved to another rider")
        elif offer["status"] != "pending" or o["status"] != "READY" or o["rider_id"]:
            error = ApiError(409, "OFFER_UNAVAILABLE", "This offer is no longer available")
        else:
            cap = db.one("SELECT capacity FROM users WHERE id=?", rider_id)["capacity"]
            held = db.one("SELECT COUNT(*) c FROM orders WHERE rider_id=? AND status NOT IN "
                          "('DELIVERED','CANCELLED')", rider_id)["c"]
            if held >= cap:
                error = ApiError(409, "CAPACITY_FULL", "Rider is at capacity")
            else:
                db.run("UPDATE offers SET status='accepted' WHERE id=?", offer_id)
                db.run("UPDATE orders SET rider_id=?, updated_at=? WHERE id=?", rider_id, time.time(), order_id)
                orders.log(order_id, "ASSIGNED")
                o = orders.get(order_id)
    if error:
        raise error
    realtime.publish(o["id"], "status", {"order_id": o["id"], "status": o["status"], "rider_id": rider_id})
    return o, True


async def worker(redis):
    while True:
        try:
            order_id = await redis.cmd("RPOP", QUEUE)
            if order_id:
                await dispatch(redis, order_id)
            else:
                await asyncio.sleep(0.05)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("dispatch worker error")  # the reconciler will retry
            await asyncio.sleep(0.5)


def expire_offers():
    with db.tx():
        rows = db.all_("SELECT id,order_id FROM offers WHERE status='pending' AND expires_at<?", time.time())
        for row in rows:
            db.run("UPDATE offers SET status='expired' WHERE id=?", row["id"])
            orders.log(row["order_id"], "OFFER_TIMEOUT")
    return [r["order_id"] for r in rows]


async def sweeper(redis):
    tick = 0
    while True:
        try:
            for order_id in expire_offers():
                await enqueue(redis, order_id)
            tick += 1
            if tick % 4 == 0:  # every ~2s
                await locations.prune(redis)
                if await redis.cmd("LLEN", QUEUE) == 0:
                    for row in db.all_(
                            "SELECT id FROM orders o WHERE status='READY' AND rider_id IS NULL AND NOT EXISTS "
                            "(SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.status='pending') "
                            "ORDER BY created_at"):
                        await enqueue(redis, row["id"])
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("sweeper error")
        await asyncio.sleep(0.5)
