import json
import time
from concurrent.futures import ThreadPoolExecutor

import requests

from conftest import wait
from helpers import H, World


def test_full_lifecycle_and_tracking(server):
    w = World(server, riders=1)
    rider = w.riders[0]
    w.ping(rider, 0.001)
    order = w.ready_order()
    offer = w.offer_for(rider, order)
    assert w.accept(rider, offer["offer_id"]).ok
    assert w.accept(rider, offer["offer_id"]).ok  # retry is harmless

    with requests.get(f"{server}/api/orders/{order['id']}/track?token={w.customer['token']}",
                      stream=True, timeout=15) as stream:
        lines = stream.iter_lines(decode_unicode=True)

        def next_event():
            name = None
            for line in lines:
                if line.startswith("event:"):
                    name = line[6:].strip()
                elif line.startswith("data:"):
                    return name, json.loads(line[5:])

        name, snap = next_event()
        assert name == "snapshot" and snap["eta_seconds"] > 0
        w.ping(rider, 0.002)
        name, data = next_event()
        assert name == "location" and data["rider_location"]
        assert w.status(order, "PICKED_UP", rider).ok
        assert next_event()[1]["status"] == "PICKED_UP"
        assert w.status(order, "DELIVERED", rider).ok
        assert next_event()[1]["status"] == "DELIVERED"


def test_idempotent_create_under_concurrency(server):
    w = World(server, riders=0)
    with ThreadPoolExecutor(20) as pool:
        results = list(pool.map(lambda _: w.create("same-key"), range(20)))
    assert len({r.json()["id"] for r in results}) == 1
    assert sorted(r.status_code for r in results).count(201) == 1
    assert w.create("same-key", price=999).status_code == 422
    assert requests.post(server + "/api/orders", headers=H(w.customer), json={}).status_code == 400


def test_illegal_transitions_roles_and_errors(server):
    w = World(server, riders=1)
    order = w.create().json()
    assert order["total"] == 200 and order["status"] == "PLACED"
    r = w.status(order, "ACCEPTED")
    assert r.status_code == 409 and r.json()["error"]["code"] == "PAYMENT_REQUIRED"
    assert w.status(order, "DELIVERED", w.riders[0]).status_code == 403  # not their order
    assert w.status(order, "READY").status_code == 409
    assert w.status(order, "ACCEPTED", w.customer).status_code == 403
    assert w.status(order, "CANCELLED", w.customer).ok
    assert w.status(order, "ACCEPTED").status_code == 409
    assert requests.get(f"{server}/api/orders/{order['id']}").status_code == 401
    stranger = World(server, riders=0).customer
    assert requests.get(f"{server}/api/orders/{order['id']}", headers=H(stranger)).status_code == 404
    assert requests.get(server + "/nope").json()["error"]["code"] == "NOT_FOUND"
    assert requests.post(server + "/api/auth/register", data="{bad").status_code == 422


def test_webhook_forged_stale_replayed(server):
    w = World(server, riders=0)
    order = w.create().json()
    assert w.pay(order, secret="wrong").status_code == 400
    assert w.pay(order, t=time.time() - 3600).status_code == 400
    assert w.pay(order, amount=1).status_code == 422
    assert w.get(order)["payment_status"] == "pending"
    assert w.pay(order, event_id="evt-1-" + order["id"]).json()["duplicate"] is False
    assert w.pay(order, event_id="evt-1-" + order["id"]).json()["duplicate"] is True


def test_nearest_first_then_late_accept_rejected(server):
    w = World(server, riders=2)
    near, far = w.riders
    w.ping(near, 0.001)
    w.ping(far, 0.02)
    order = w.ready_order()
    first = w.offer_for(near, order)
    assert w.offers(far) == []
    second = w.offer_for(far, order)  # moves on after the 2s test timeout
    late = w.accept(near, first["offer_id"])
    assert late.status_code == 409 and late.json()["error"]["code"] == "OFFER_EXPIRED"
    assert w.accept(far, second["offer_id"]).ok
    assert w.get(order)["rider_id"] == far["id"]


def test_capacity_and_single_assignment_race(server):
    w = World(server, riders=2, capacity=2)
    for r in w.riders:
        w.ping(r)
    with ThreadPoolExecutor(12) as pool:
        placed = list(pool.map(lambda _: w.ready_order(), range(12)))
    time.sleep(0.5)
    offered = [(r, o) for r in w.riders for o in w.offers(r)]
    assert len(offered) == 4  # 2 riders x capacity 2
    assert len({o["order_id"] for _, o in offered}) == 4  # never the same order twice
    with ThreadPoolExecutor(16) as pool:  # every accept sent several times at once
        codes = list(pool.map(lambda p: w.accept(p[0], p[1]["offer_id"]).status_code, offered * 4))
    assert set(codes) == {200}
    riders = [w.get(o)["rider_id"] for o in placed]
    assert all(riders.count(r["id"]) == 2 for r in w.riders)


def test_silent_rider_goes_offline(server):
    w = World(server, riders=1)
    w.ping(w.riders[0])
    time.sleep(6)  # RIDER_STALE_S=5 in tests
    w.ready_order()
    time.sleep(1)
    assert w.offers(w.riders[0]) == []
    w.ping(w.riders[0])
    wait(lambda: w.offers(w.riders[0]))  # reconciler picks the order up again


def test_support_is_grounded_and_admin_delays(server):
    w = World(server, riders=0)
    order = w.create().json()
    r = requests.post(server + "/api/support/ask", headers=H(w.customer),
                      json={"question": "Where is my order?"}).json()
    assert r["status"] == "PLACED" and "waiting for the restaurant" in r["answer"]
    assert r["tool_calls"] == ["get_order_status"]
    stranger = World(server, riders=0).customer
    assert requests.post(server + "/api/support/ask", headers=H(stranger),
                         json={"question": "status", "order_id": order["id"]}).status_code == 404
    token = requests.post(server + "/api/auth/login",
                          json={"email": "admin@test.local", "password": "admin-password"}).json()["token"]
    data = requests.get(server + "/api/admin/delays", headers={"Authorization": f"Bearer {token}"}).json()
    assert data["summary"]


def test_rate_limit(server):
    customer = World(server, riders=0).customer
    with requests.Session() as s:
        codes = [s.get(server + "/api/orders/none", headers=H(customer)).status_code for _ in range(450)]
    assert 429 in codes
