"""Rider positions live only in Redis: GEO set for nearest queries, sorted set for
liveness, hash for speed. A ping is O(log N) and never touches the database."""
import time

from . import geo
from .config import settings

GEO, SEEN, POS = "riders:geo", "riders:seen", "riders:pos"

_PRUNE = """
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, 1000)
for _, id in ipairs(stale) do
  redis.call('ZREM', KEYS[1], id); redis.call('ZREM', KEYS[2], id); redis.call('HDEL', KEYS[3], id)
end
return #stale
"""


async def ping(redis, rider_id, lat, lng):
    now = time.time()
    old = await position(redis, rider_id)
    speed = geo.DEFAULT_SPEED_KMH
    if old and now - old["at"] >= 1:
        observed = geo.km((old["lat"], old["lng"]), (lat, lng)) / (now - old["at"]) * 3600
        # Smooth and clamp so a GPS jump or a red light cannot wreck the ETA.
        speed = min(60.0, max(8.0, 0.7 * old["speed"] + 0.3 * observed))
    elif old:
        speed = old["speed"]
    await redis.pipeline(
        ("GEOADD", GEO, lng, lat, rider_id),
        ("ZADD", SEEN, now, rider_id),
        ("HSET", POS, rider_id, f"{lat},{lng},{now},{speed}"),
    )
    return {"lat": lat, "lng": lng, "at": now, "speed": speed}


async def position(redis, rider_id):
    raw = await redis.cmd("HGET", POS, rider_id)
    if not raw:
        return None
    lat, lng, at, speed = map(float, raw.split(","))
    return {"lat": lat, "lng": lng, "at": at, "speed": speed}


async def nearest(redis, lat, lng):
    """[(rider_id, distance_km)] of online riders within the radius, closest first."""
    found = await redis.cmd("GEOSEARCH", GEO, "FROMLONLAT", lng, lat,
                            "BYRADIUS", settings.radius_km, "km", "ASC", "COUNT", 500, "WITHDIST")
    if not found:
        return []
    seen = await redis.cmd("ZMSCORE", SEEN, *[r[0] for r in found])
    cutoff = time.time() - settings.rider_stale
    return [(r[0], float(r[1])) for r, s in zip(found, seen) if s is not None and float(s) >= cutoff]


async def prune(redis):
    return await redis.cmd("EVAL", _PRUNE, 3, GEO, SEEN, POS, time.time() - settings.rider_stale)
