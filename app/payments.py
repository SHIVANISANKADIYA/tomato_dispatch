import hashlib
import hmac
import json
import time

from . import db, orders, realtime
from .config import settings
from .errors import ApiError


def verify(header, raw):
    if not settings.webhook_secret:
        raise ApiError(503, "NOT_CONFIGURED", "Webhook secret is not set")
    try:
        parts = dict(p.strip().split("=", 1) for p in header.split(","))
        t, given = int(parts["t"]), parts["v1"]
    except (ValueError, KeyError):
        raise ApiError(400, "INVALID_SIGNATURE", "Malformed X-Signature header")
    expected = hmac.new(settings.webhook_secret.encode(), str(parts["t"]).encode() + b"." + raw,
                        hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected.encode(), given.encode()):
        raise ApiError(400, "INVALID_SIGNATURE", "Signature mismatch")
    if abs(time.time() - t) > settings.webhook_tolerance:
        raise ApiError(400, "STALE_SIGNATURE", "Timestamp outside tolerance")


def handle(raw):
    try:
        event = json.loads(raw)
        event_id, kind = str(event["id"]), str(event["type"])
        order_id = str(event["data"]["order_id"])
        amount = float(event["data"]["amount"])
    except (ValueError, KeyError, TypeError):
        raise ApiError(400, "VALIDATION_ERROR", "Expected {id, type, data:{order_id, amount}}")
    if kind != "payment.succeeded":
        return {"received": True, "ignored": True}
    with db.tx():
        if db.one("SELECT 1 FROM payment_events WHERE id=?", event_id):
            return {"received": True, "duplicate": True}
        o = orders.get(order_id)
        if abs(amount - o["total"]) > 0.005:
            raise ApiError(422, "AMOUNT_MISMATCH", "Amount does not match the order total")
        if o["status"] == "CANCELLED":
            raise ApiError(409, "ORDER_CANCELLED", "Order is cancelled; refund the payment")
        db.run("INSERT INTO payment_events VALUES(?,?,?)", event_id, order_id, time.time())
        if o["payment_status"] != "paid":
            db.run("UPDATE orders SET payment_status='paid', updated_at=? WHERE id=?", time.time(), order_id)
            orders.log(order_id, "PAID")
    realtime.publish(order_id, "payment", {"order_id": order_id, "payment_status": "paid"})
    return {"received": True, "duplicate": False}
