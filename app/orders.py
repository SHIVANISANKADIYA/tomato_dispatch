import json
import time

from . import db, geo, locations, realtime
from .errors import ApiError

FINAL = ("DELIVERED", "CANCELLED")
TRANSITIONS = {
    "PLACED": {"ACCEPTED", "CANCELLED"},
    "ACCEPTED": {"READY", "CANCELLED"},
    "READY": {"PICKED_UP", "CANCELLED"},
    "PICKED_UP": {"DELIVERED"},
    "DELIVERED": set(),
    "CANCELLED": set(),
}
PREP_S = 15 * 60


def get(order_id):
    row = db.one("SELECT * FROM orders WHERE id=?", order_id)
    if not row:
        raise ApiError(404, "NOT_FOUND", "Order not found")
    return row


def to_json(o):
    return {"id": o["id"], "status": o["status"], "total": o["total"],
            "payment_status": o["payment_status"], "customer_id": o["customer_id"],
            "restaurant_id": o["restaurant_id"], "rider_id": o["rider_id"],
            "items": json.loads(o["items"]), "created_at": o["created_at"], "updated_at": o["updated_at"]}


def can_view(user, o):
    return user["role"] == "admin" or user["id"] in (o["customer_id"], o["restaurant_id"], o["rider_id"])


def log(order_id, event):
    db.run("INSERT INTO order_events(order_id,type,at) VALUES(?,?,?)", order_id, event, time.time())


def change_status(user, order_id, new):
    with db.tx():
        o = get(order_id)
        role, uid = user["role"], user["id"]
        if not can_view(user, o):
            raise ApiError(403, "FORBIDDEN", "Not your order")
        allowed = {
            "restaurant": {"ACCEPTED", "READY", "CANCELLED"},
            "rider": {"PICKED_UP", "DELIVERED"},
            "customer": {"CANCELLED"},
            "admin": {"ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"},
        }[role]
        if new not in allowed:
            raise ApiError(403, "FORBIDDEN", f"A {role} cannot set {new}")
        if new not in TRANSITIONS[o["status"]]:
            raise ApiError(409, "ILLEGAL_TRANSITION", f"Cannot move from {o['status']} to {new}")
        if role == "customer" and o["status"] != "PLACED":
            raise ApiError(409, "ILLEGAL_TRANSITION", "Customers can cancel only before acceptance")
        if new == "ACCEPTED" and o["payment_status"] != "paid":
            raise ApiError(409, "PAYMENT_REQUIRED", "Payment has not succeeded yet")
        if new in ("PICKED_UP", "DELIVERED") and not o["rider_id"]:
            raise ApiError(409, "NO_RIDER", "No rider is assigned")
        db.run("UPDATE orders SET status=?, updated_at=? WHERE id=?", new, time.time(), order_id)
        if new == "CANCELLED":
            db.run("UPDATE offers SET status='cancelled' WHERE order_id=? AND status IN ('pending','accepted')",
                   order_id)
        log(order_id, new)
        o = get(order_id)
    realtime.publish(order_id, "status", {"order_id": order_id, "status": new})
    return o


async def tracking(redis, o):
    """Snapshot with rider position and ETA in seconds (None when unknowable)."""
    data = {"order_id": o["id"], "status": o["status"], "rider_id": o["rider_id"],
            "rider_location": None, "eta_seconds": None}
    if o["status"] in FINAL:
        return data
    r = db.one("SELECT lat,lng FROM users WHERE id=?", o["restaurant_id"])
    rest, drop = (r["lat"], r["lng"]), (o["drop_lat"], o["drop_lng"])
    pos = await locations.position(redis, o["rider_id"]) if o["rider_id"] else None
    prep_left = 0.0
    if o["status"] in ("PLACED", "ACCEPTED"):
        start = db.one("SELECT at FROM order_events WHERE order_id=? AND type='ACCEPTED'", o["id"])
        prep_left = max(60.0, PREP_S - (time.time() - start["at"])) if start else PREP_S
    speed = pos["speed"] if pos else geo.DEFAULT_SPEED_KMH
    if pos:
        data["rider_location"] = {"lat": pos["lat"], "lng": pos["lng"], "at": pos["at"]}
    here = (pos["lat"], pos["lng"]) if pos else None
    if o["status"] == "PICKED_UP":
        eta = geo.travel_s(here or rest, drop, speed)
    else:
        to_rest = geo.travel_s(here, rest, speed) if here else 5 * 60
        eta = max(prep_left, to_rest) + geo.travel_s(rest, drop, speed)
    data["eta_seconds"] = round(eta)
    return data
