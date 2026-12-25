import math

ROAD_FACTOR = 1.3  # straight line -> road distance
DEFAULT_SPEED_KMH = 22.0


def km(a, b):
    lat1, lng1, lat2, lng2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def travel_s(a, b, speed_kmh=DEFAULT_SPEED_KMH):
    return km(a, b) * ROAD_FACTOR / speed_kmh * 3600
