"""Load simulator: moving riders, orders paid through the signed webhook, then delivered.
Needs the server running with EVAL_MODE=1.

  python scripts/simulate.py --url http://127.0.0.1:8000 --orders 200 --riders 100 --duration 120
"""
import argparse
import hashlib
import hmac
import json
import random
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

import requests

p = argparse.ArgumentParser()
p.add_argument("--url", default="http://127.0.0.1:8000")
p.add_argument("--secret", default="whsec_aiopen_r2_test")
p.add_argument("--orders", type=int, default=200)
p.add_argument("--riders", type=int, default=100)
p.add_argument("--duration", type=float, default=120)
p.add_argument("--capacity", type=int, default=2)
a = p.parse_args()

local = threading.local()


def call(method, path, token=None, **kw):
    if not hasattr(local, "s"):
        local.s = requests.Session()
    headers = kw.pop("headers", {})
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return local.s.request(method, a.url + path, headers=headers, timeout=20, **kw)


near = {"lat": 17.44, "lng": 78.38}
actors = call("POST", "/api/eval/actors", json={
    "riders": a.riders, "restaurants": 10, "customers": 20, "near": near, "rider_capacity": a.capacity}).json()
riders, restaurants, customers = actors["riders"], actors["restaurants"], actors["customers"]

lock = threading.Lock()
assigned = {}            # order_id -> set of riders whose accept succeeded
held = {r["id"]: set() for r in riders}
peak = {r["id"]: 0 for r in riders}
ready_at, assign_delay, errors, delivered = {}, [], [], set()
stop = threading.Event()


def check(res, what):
    if res.status_code >= 400:
        with lock:
            errors.append((what, res.status_code, res.text[:200]))
    return res


def rider_loop(r):
    lat = near["lat"] + random.uniform(-0.01, 0.01)
    lng = near["lng"] + random.uniform(-0.01, 0.01)
    jobs = {}  # order_id -> time of next step, state
    last_ping = 0
    while not stop.is_set():
        try:
            if time.time() - last_ping >= 5:
                lat += random.uniform(-0.0003, 0.0003)
                lng += random.uniform(-0.0003, 0.0003)
                check(call("POST", f"/api/riders/{r['id']}/location", r["token"], json={"lat": lat, "lng": lng}),
                      "ping")
                last_ping = time.time()
            for offer in call("GET", f"/api/riders/{r['id']}/offers", r["token"]).json()["offers"]:
                res = call("POST", f"/api/riders/{r['id']}/offers/{offer['offer_id']}/accept", r["token"])
                if res.status_code == 200:
                    oid = offer["order_id"]
                    with lock:
                        assigned.setdefault(oid, set()).add(r["id"])
                        held[r["id"]].add(oid)
                        peak[r["id"]] = max(peak[r["id"]], len(held[r["id"]]))
                        assign_delay.append(time.time() - ready_at.get(oid, time.time()))
                    jobs[oid] = [time.time() + random.uniform(3, 8), "PICKED_UP"]
                elif res.status_code != 409:  # 409 = lost a race or timed out: expected
                    check(res, "accept")
            for oid, (when, step) in list(jobs.items()):
                if time.time() < when:
                    continue
                if step == "DELIVERED":
                    with lock:  # released before the server can hand out the next order
                        held[r["id"]].discard(oid)
                res = check(call("POST", f"/api/orders/{oid}/status", r["token"], json={"status": step}), step)
                if step == "PICKED_UP" and res.ok:
                    jobs[oid] = [time.time() + random.uniform(5, 12), "DELIVERED"]
                else:
                    del jobs[oid]
                    with lock:
                        delivered.add(oid)
        except requests.RequestException as e:
            with lock:
                errors.append(("rider", 0, str(e)[:200]))
        time.sleep(0.5)


def place(i):
    c, rest = random.choice(customers), random.choice(restaurants)
    order = check(call("POST", "/api/orders", c["token"], headers={"Idempotency-Key": str(uuid.uuid4())},
                       json={"restaurant_id": rest["id"], "items": [{"name": "meal", "qty": 1, "price": 250}]}),
                  "create").json()
    raw = json.dumps({"id": f"evt_{uuid.uuid4().hex}", "type": "payment.succeeded",
                      "data": {"order_id": order["id"], "amount": order["total"]}}).encode()
    t = int(time.time())
    sig = hmac.new(a.secret.encode(), f"{t}.".encode() + raw, hashlib.sha256).hexdigest()
    check(call("POST", "/api/payments/webhook", data=raw, headers={"X-Signature": f"t={t},v1={sig}"}), "pay")
    for status in ("ACCEPTED", "READY"):
        if status == "READY":
            ready_at[order["id"]] = time.time()
        check(call("POST", f"/api/orders/{order['id']}/status", rest["token"], json={"status": status}), status)


threads = [threading.Thread(target=rider_loop, args=(r,), daemon=True) for r in riders]
for t in threads:
    t.start()
time.sleep(3)
start = time.time()
with ThreadPoolExecutor(32) as pool:
    futures = []
    for i in range(a.orders):
        time.sleep(max(0, start + i * a.duration / a.orders - time.time()))
        futures.append(pool.submit(place, i))
    for f in futures:
        f.result()
while len(delivered) < a.orders and time.time() - start < a.duration + 120:
    time.sleep(1)
stop.set()
for t in threads:
    t.join(5)

double = sum(len(v) > 1 for v in assigned.values())
over = sum(v > a.capacity for v in peak.values())
delays = sorted(assign_delay) or [0]
print(f"orders={a.orders} assigned={len(assigned)} delivered={len(delivered)} time={time.time() - start:.0f}s")
print(f"double_assigned={double} riders_over_capacity={over} unexpected_errors={len(errors)}")
print(f"ready->assigned median={delays[len(delays) // 2]:.2f}s p95={delays[int(len(delays) * .95)]:.2f}s")
for e in errors[:5]:
    print("error:", e)
raise SystemExit(1 if double or over or errors or len(delivered) < a.orders else 0)
