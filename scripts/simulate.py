"""Load simulator for the current Node API (defaults: 200 orders and 100 moving riders).

Start Docker Compose first, then run:
  python scripts/simulate.py
Quick run:
  python scripts/simulate.py --orders 4 --riders 2 --duration 2
"""
import argparse
import hashlib
import hmac
import json
import os
import random
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed

import requests

parser = argparse.ArgumentParser()
parser.add_argument("--url", default=os.environ.get("TEST_API_URL", "http://127.0.0.1:3000"))
parser.add_argument("--secret", default=os.environ.get("WEBHOOK_SECRET", "whsec_aiopen_r2_test"))
parser.add_argument("--orders", type=int, default=200)
parser.add_argument("--riders", type=int, default=100)
parser.add_argument("--duration", type=float, default=120, help="seconds over which to place orders")
parser.add_argument("--capacity", type=int, default=2)
parser.add_argument("--timeout", type=float, default=180, help="maximum seconds to wait for deliveries")
args = parser.parse_args()
base = args.url.rstrip("/")
near = {"lat": 17.44, "lng": 78.38}
lock = threading.Lock()
stop = threading.Event()
errors = []
assigned = {}
held = {}
peak = {}
delivered = set()
ready_at = {}
assignment_delays = []
sessions = threading.local()


def session():
    if not hasattr(sessions, "http"):
        sessions.http = requests.Session()
    return sessions.http


def request(method, path, token=None, **kwargs):
    headers = kwargs.pop("headers", {})
    if token:
        headers["Authorization"] = "Bearer " + token
    last_error = None
    for attempt in range(4):
        try:
            return session().request(method, base + path, headers=headers, timeout=20, **kwargs)
        except requests.RequestException as error:
            last_error = error
            time.sleep(0.2 * (attempt + 1))
    raise last_error


def check(response, label, expected=(200, 201)):
    if response.status_code not in expected:
        with lock:
            errors.append((label, response.status_code, response.text[:250]))
        return False
    return True


if not 1 <= args.riders <= 100 or args.orders < 1 or args.capacity < 1:
    raise SystemExit("riders must be 1..100; orders and capacity must be positive")
health = request("GET", "/health")
if not health.ok:
    raise SystemExit("API is not healthy at " + base)
actors_response = request("POST", "/api/eval/actors", json={
    "riders": args.riders,
    "restaurants": min(10, args.riders),
    "customers": min(100, max(20, args.orders)),
    "near": near,
    "rider_capacity": args.capacity,
})
if not check(actors_response, "create-actors", (201,)):
    raise SystemExit("Could not create simulator actors")
actors = actors_response.json()
riders, restaurants, customers = actors["riders"], actors["restaurants"], actors["customers"]
riders_by_restaurant = {}
for index, rider in enumerate(riders):
    restaurant = restaurants[index % len(restaurants)]
    riders_by_restaurant.setdefault(restaurant["id"], []).append(rider)
    held[rider["id"]] = set()
    peak[rider["id"]] = 0


def advance(order_id, token, target):
    response = request("POST", "/api/orders/" + order_id + "/status", token, json={"status": target})
    if response.status_code == 200:
        return True
    if response.status_code == 409:
        current = request("GET", "/api/orders/" + order_id, token)
        ranks = {"PLACED": 0, "ACCEPTED": 1, "READY": 2, "PICKED_UP": 3, "DELIVERED": 4}
        if current.ok and ranks.get(current.json().get("status"), -1) >= ranks.get(target, 100):
            return True
    return check(response, "advance-" + target)


def pay(order):
    event = {"id": "sim-" + uuid.uuid4().hex, "type": "payment.succeeded",
             "data": {"order_id": order["id"], "amount": order["total"]}}
    raw = json.dumps(event, separators=(",", ":")).encode()
    timestamp = int(time.time())
    signature = hmac.new(args.secret.encode(), str(timestamp).encode() + b"." + raw, hashlib.sha256).hexdigest()
    return request("POST", "/api/payments/webhook", data=raw,
                   headers={"Content-Type": "application/json", "X-Signature": "t=" + str(timestamp) + ",v1=" + signature})


def place(index):
    customer = customers[index % len(customers)]
    restaurant = restaurants[index % len(restaurants)]
    payload = {
        "restaurant_id": restaurant["id"],
        "items": [{"name": "simulated meal", "quantity": 1, "price": 250}],
        "delivery_address": "Simulation address " + str(index),
        "lat": near["lat"] + random.uniform(-0.006, 0.006),
        "lng": near["lng"] + random.uniform(-0.006, 0.006),
        "total": 250,
    }
    created = request("POST", "/api/orders", customer["token"],
                      headers={"Idempotency-Key": "sim-" + str(uuid.uuid4())}, json=payload)
    if not check(created, "create", (201,)):
        return None
    order = created.json()
    if not check(pay(order), "payment"):
        return None
    for status in ("ACCEPTED", "READY"):
        if status == "ready":
            with lock:
                ready_at[order["id"]] = time.time()
        if not advance(order["id"], restaurant["token"], status):
            return None
    return {"order": order, "customer": customer, "restaurant": restaurant}


def rider_loop(rider):
    jobs = {}
    lat = near["lat"] + random.uniform(-0.004, 0.004)
    lng = near["lng"] + random.uniform(-0.004, 0.004)
    last_ping = 0
    seen = set()
    while not stop.is_set():
        try:
            if time.time() - last_ping >= 5:
                lat += random.uniform(-0.0003, 0.0003)
                lng += random.uniform(-0.0003, 0.0003)
                response = request("POST", "/api/riders/" + rider["id"] + "/location",
                                   rider["token"], json={"lat": lat, "lng": lng})
                check(response, "location-ping")
                last_ping = time.time()
            offers_response = request("GET", "/api/riders/" + rider["id"] + "/offers", rider["token"])
            if offers_response.ok:
                for offer in offers_response.json()["offers"]:
                    if offer["offer_id"] in seen:
                        continue
                    accepted = request("POST", "/api/riders/" + rider["id"] + "/offers/" + offer["offer_id"] + "/accept",
                                       rider["token"], json={})
                    if accepted.status_code == 409:
                        continue
                    if not check(accepted, "accept-offer"):
                        continue
                    seen.add(offer["offer_id"])
                    with lock:
                        previous = assigned.get(offer["order_id"])
                        if previous and previous != rider["id"]:
                            errors.append(("double-assignment", 409, offer["order_id"]))
                        assigned[offer["order_id"]] = rider["id"]
                        held[rider["id"]].add(offer["order_id"])
                        peak[rider["id"]] = max(peak[rider["id"]], len(held[rider["id"]]))
                        assignment_delays.append(time.time() - ready_at.get(offer["order_id"], time.time()))
                    jobs[offer["order_id"]] = [time.time() + random.uniform(2, 5), "PICKED_UP", rider]
            now = time.time()
            for order_id, (due, status, owner) in list(jobs.items()):
                if now < due:
                    continue
                if not advance(order_id, owner["token"], status):
                    jobs.pop(order_id, None)
                    continue
                if status == "PICKED_UP":
                    jobs[order_id] = [now + random.uniform(3, 8), "delivered", owner]
                else:
                    with lock:
                        delivered.add(order_id)
                        held[owner["id"]].discard(order_id)
                    jobs.pop(order_id, None)
        except requests.RequestException as error:
            with lock:
                errors.append(("rider-loop", 0, str(error)[:250]))
        time.sleep(0.75)


threads = [threading.Thread(target=rider_loop, args=(rider,), daemon=True) for rider in riders]
for thread in threads:
    thread.start()
start = time.time()
placed = []
with ThreadPoolExecutor(max_workers=min(32, max(4, args.orders))) as executor:
    futures = []
    for index in range(args.orders):
        target = start + index * args.duration / max(1, args.orders)
        time.sleep(max(0, target - time.time()))
        futures.append(executor.submit(place, index))
    for future in as_completed(futures):
        result = future.result()
        if result:
            placed.append(result)

deadline = time.time() + args.timeout
while len(delivered) < len(placed) and time.time() < deadline:
    time.sleep(1)
stop.set()
for thread in threads:
    thread.join(timeout=5)

double_assignment_errors = sum(1 for error in errors if error[0] == "double-assignment")
over_capacity = sum(1 for value in peak.values() if value > args.capacity)
delays = sorted(assignment_delays)
print("orders_requested={} orders_created={} assigned={} delivered={}".format(args.orders, len(placed), len(assigned), len(delivered)))
print("double_assignment_errors={} riders_over_capacity={} errors={}".format(double_assignment_errors, over_capacity, len(errors)))
if delays:
    p95 = delays[min(len(delays) - 1, int(len(delays) * 0.95))]
    print("ready_to_assignment_median_seconds={:.2f} p95_seconds={:.2f}".format(delays[len(delays) // 2], p95))
for error in errors[:10]:
    print("error:", error)
raise SystemExit(1 if errors or over_capacity or len(delivered) < len(placed) else 0)
