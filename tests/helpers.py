import hashlib
import hmac
import json
import random
import time
import uuid

import requests

from conftest import SECRET, wait


def H(actor, **extra):
    return {"Authorization": f"Bearer {actor['token']}", **extra}


class World:
    """Each World sits in its own part of the map so tests do not share riders."""

    def __init__(self, base, riders=3, capacity=2):
        self.base = base
        self.near = {"lat": random.uniform(-60, 60), "lng": random.uniform(-170, 170)}
        r = requests.post(base + "/api/eval/actors", json={
            "riders": riders, "restaurants": 1, "customers": 1, "near": self.near, "rider_capacity": capacity})
        assert r.status_code == 201, r.text
        data = r.json()
        self.riders, self.restaurant, self.customer = data["riders"], data["restaurants"][0], data["customers"][0]

    def ping(self, rider, offset=0.0):
        r = requests.post(f"{self.base}/api/riders/{rider['id']}/location", headers=H(rider),
                          json={"lat": self.near["lat"] + offset, "lng": self.near["lng"]})
        assert r.ok, r.text

    def create(self, key=None, price=100):
        return requests.post(self.base + "/api/orders",
                             headers=H(self.customer, **{"Idempotency-Key": key or str(uuid.uuid4())}),
                             json={"restaurant_id": self.restaurant["id"],
                                   "items": [{"name": "thali", "qty": 2, "price": price}]})

    def pay(self, order, event_id=None, amount=None, secret=SECRET, t=None):
        raw = json.dumps({"id": event_id or str(uuid.uuid4()), "type": "payment.succeeded",
                          "data": {"order_id": order["id"],
                                   "amount": order["total"] if amount is None else amount}}).encode()
        t = int(t or time.time())
        sig = hmac.new(secret.encode(), f"{t}.".encode() + raw, hashlib.sha256).hexdigest()
        return requests.post(self.base + "/api/payments/webhook", data=raw,
                             headers={"X-Signature": f"t={t},v1={sig}"})

    def status(self, order, new, actor=None):
        return requests.post(f"{self.base}/api/orders/{order['id']}/status",
                             headers=H(actor or self.restaurant), json={"status": new})

    def ready_order(self):
        order = self.create().json()
        assert self.pay(order).ok
        assert self.status(order, "ACCEPTED").ok
        assert self.status(order, "READY").ok
        return order

    def offers(self, rider):
        return requests.get(f"{self.base}/api/riders/{rider['id']}/offers", headers=H(rider)).json()["offers"]

    def accept(self, rider, offer_id):
        return requests.post(f"{self.base}/api/riders/{rider['id']}/offers/{offer_id}/accept", headers=H(rider))

    def offer_for(self, rider, order):
        return wait(lambda: next((o for o in self.offers(rider) if o["order_id"] == order["id"]), None))

    def get(self, order):
        return requests.get(f"{self.base}/api/orders/{order['id']}", headers=H(self.customer)).json()
