# Tomato: order dispatch backend

Python (Starlette), Redis and SQLite in one deployable. API docs at `/docs`.

## Run
```bash
pip install -r requirements-dev.txt
redis-server --daemonize yes
export EVAL_MODE=1 PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test JWT_SECRET=$(openssl rand -hex 32)
uvicorn app.main:app --port 8000          # keep it to one worker process
pytest -q                                 # starts its own Redis and server
python scripts/simulate.py --orders 200 --riders 100 --duration 120
```
Docker: `docker build -t tomato . && docker run -p 8000:8000 --env-file .env.example tomato`

## Flow
1. Customer: `POST /api/orders` with `Idempotency-Key`, body
   `{"restaurant_id", "items":[{"name","qty","price"}], "delivery_location":{"lat","lng"}}`
2. Payment provider: signed webhook marks the order paid
3. Restaurant: `ACCEPTED` (refused with `PAYMENT_REQUIRED` until paid), then `READY`
4. Worker offers the order to the nearest free rider; rider accepts
5. Rider: `PICKED_UP`, then `DELIVERED`

```
PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED
   \__________\__________\--> CANCELLED
```
Cancel: customer only while PLACED; restaurant or admin any time before pickup.

## Tracking (SSE)
`GET /api/orders/:id/track` with a Bearer header or `?token=`.
Events: `snapshot`, `status`, `payment`, `location`, `eta` (every 5 s when quiet). Each carries
`status`, `rider_location` and `eta_seconds`. The stream ends at DELIVERED or CANCELLED.

ETA = straight-line distance x 1.3 at the rider's smoothed speed, plus remaining prep time
(15 min assumed). It is an estimate without road or traffic data.

## Design answers

### How is double assignment prevented?
- Offer and accept each run in a `BEGIN IMMEDIATE` transaction that re-checks order state and rider load,
  with no `await` inside.
- A partial unique index allows one pending or accepted offer per order.
- Pending offers count toward capacity, so a rider is never over-offered.

### What if a rider accepts after the timeout?
Accept compares the current time with `expires_at` in the same transaction. A late accept gets
`409 OFFER_EXPIRED`, even if the sweeper has not run yet, and the order is re-queued.
Riders are retried only after everyone nearby has had a turn.

### How do location writes scale?
A ping touches only Redis (GEOADD, ZADD, HSET: O(log N)), never SQLite. 100 riders every 5 s is 20 pings/s.
For many cities: one geo key per city, Redis Cluster, and batched writes.

### What if the worker crashes or the queue loses a job?
The database is the truth. A reconciler re-queues READY orders with no rider and no live offer.

## Limits
- Single instance: SQLite and in-process SSE. To scale out, move to PostgreSQL (row locks) and Redis pub/sub.
- A rider who goes silent *after* accepting keeps the order; an admin can cancel before pickup.
- There is no menu service, so item prices come from the client. A real system must price on the server.
- Hosts with temporary disks lose the SQLite file on redeploy.

## Settings
`OFFER_TIMEOUT_S=30`, `RIDER_STALE_S=60`, `DISPATCH_RADIUS_KM=5`, `RATE_LIMIT_PER_S=50`,
`RATE_LIMIT_BURST=200`, `BATCHING=1` (prefer a rider already collecting from the same restaurant
for a drop within 1.5 km; this overrides strict nearest-first).

## AI support
`POST /api/support/ask {"question", "order_id"?}`. Without `ANTHROPIC_API_KEY` it answers from templates
built on real order data. With a key, the model calls `get_order_status`, and an answer that claims a wrong
status is replaced by the template (a phrase check, so not exhaustive).
Ops: `GET /api/admin/delays` classifies delay reasons.

# tomato_dispatch
Food delivery dispatch backend: assigns riders in real time, prevents double assignment, and streams live tracking with ETA.

