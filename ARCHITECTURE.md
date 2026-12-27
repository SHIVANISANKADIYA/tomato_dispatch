# Architecture

## Overview

The app separates the order API, asynchronous dispatch worker, rider-location ingestion, and realtime tracking. PostgreSQL is the durable source for accounts and orders. Redis stores the dispatch stream, current rider coordinates and GEO index, short-lived order cache, and SSE Pub/Sub events.

~~~mermaid
flowchart LR
  Customer[Customer browser] -->|HTTPS| Frontend[React storefront]
  Rider[Rider browser and GPS] -->|HTTPS location pings| Frontend
  Frontend -->|REST /api| API[Express API]
  Frontend -->|SSE tracking| API
  API -->|transactions and order facts| Postgres[(PostgreSQL)]
  API -->|GEO, latest pings, cache, Pub/Sub| Redis[(Redis or Render Key Value)]
  API -->|dispatch outbox in order transaction| Postgres
  Worker[Dispatch worker] -->|read outbox and publish| Postgres
  Worker -->|Redis Stream| Redis
  Worker -->|lock order and rider; persist offers| Postgres
  Worker -->|GEOSEARCH live riders| Redis
  Redis -->|SSE event fan-out| API
~~~

In Docker Compose, Nginx serves React and proxies /api and /docs to the API. PostgreSQL, Redis, API, worker, and frontend run as separate containers. In Render, the frontend is a static site. The API web service supervises HTTP API and worker processes together; PostgreSQL and Redis-compatible Key Value are managed services.

## Modules

| Module | Responsibility |
| --- | --- |
| src/api/server.js | Express setup, routes, /health, Swagger UI, startup and shutdown. |
| src/api/routes/orders.js | Idempotent create, access checks, status changes, cancellation, SSE subscription. |
| src/api/routes/riders.js | Location pings, offer list, offer acceptance. |
| src/api/routes/payments.js | Mock charge and signed webhook verification. |
| src/api/routes/support.js | Order facts support and delay classification. |
| src/api/auth.js and routes/auth.js | Customer registration, login, scrypt password hash, JWT and admin bootstrap. |
| src/api/middleware/auth.js | Authentication, role checks, order access rules. |
| src/api/db.js | PostgreSQL pool, base schema initialization, migrations. |
| src/api/queue.js | Redis Stream name and queue helper. |
| src/workers/dispatch.js | Outbox publication, stream consumer, rider selection and retries. |
| src/realtime/sse.js | Redis Pub/Sub subscription and per-order SSE fan-out. |
| tomato-delivery-frontend/src | Storefront, checkout, tracking, rider location and admin rider UI. |
| scripts/render-start.js | Supervises API and worker processes on Render. |

## Order creation and payment

1. A customer calls POST /api/orders with a JWT and Idempotency-Key.
2. The API validates input and opens a PostgreSQL transaction.
3. It stores an order and idempotency key with a request hash. Reusing a key with changed request data returns a conflict.
4. Demo checkout calls POST /api/payments/mock/charge. The mock provider signs a payment.succeeded event and calls POST /api/payments/webhook.
5. The webhook checks timestamp, HMAC over raw bytes, amount, and event ID. Duplicate IDs are ignored.
6. A restaurant can move PLACED to ACCEPTED only after payment succeeds.

## Asynchronous dispatch

~~~mermaid
sequenceDiagram
  participant Restaurant
  participant API
  participant DB as PostgreSQL
  participant Worker
  participant Redis
  participant Rider

  Restaurant->>API: POST /api/orders/:id/status with READY
  API->>DB: Update order and insert outbox event in one transaction
  Worker->>DB: Poll unpublished outbox rows
  Worker->>Redis: XADD dispatch:orders
  Worker->>Redis: XREADGROUP consumer group
  Worker->>Redis: GEOSEARCH within configured radius
  Worker->>DB: Lock order and candidate rider; check capacity
  Worker->>DB: Insert offer with 30-second expiry
  Rider->>API: GET /api/riders/:id/offers
  Rider->>API: POST /api/riders/:id/offers/:offerId/accept
  API->>DB: Lock offer, order, rider; recheck expiry and capacity
  API->>DB: Set rider_id and expire other pending offers
~~~

The HTTP request that marks READY writes the order and outbox event; it does not search riders inline. The worker reads the outbox, publishes to Redis Streams, ranks active Redis GEO results, then persists a timed offer. A periodic ready-order scan retries orders without an active offer.

## Location and tracking

The rider posts to POST /api/riders/:id/location. The API verifies that the JWT actor matches the rider, updates a Redis hash and GEO entry, and records latest ping time. It recalculates ETA for active orders and publishes location_update. Dispatch ignores stale locations; the rider hash expires after 60 seconds without a ping.

The customer subscribes to GET /api/orders/:id/track. The API checks order access, sends initial_state with order and fresh rider position, then writes Redis Pub/Sub events as SSE. Heartbeat comments keep connections alive. ETA is a straight-line estimate at an assumed speed, not traffic-aware routing.

## Data model

~~~mermaid
erDiagram
  CUSTOMERS ||--o{ ORDERS : places
  RESTAURANTS ||--o{ ORDERS : prepares
  RESTAURANTS ||--o{ RIDERS : has
  RIDERS o|--o{ ORDERS : assigned
  ORDERS ||--o{ DISPATCH_OFFERS : offered
  RIDERS ||--o{ DISPATCH_OFFERS : receives
  ORDERS ||--o{ IDEMPOTENCY_KEYS : deduplicated_by
  ORDERS ||--o{ SUPPORT_TICKETS : classified_by
  APP_USERS o|--o{ SUPPORT_TICKETS : creates

  CUSTOMERS {
    uuid id PK
    text name
    text email
    text phone
  }
  RESTAURANTS {
    uuid id PK
    text name
    decimal lat
    decimal lng
  }
  RIDERS {
    uuid id PK
    uuid restaurant_id FK
    decimal max_capacity
    boolean is_active
  }
  ORDERS {
    uuid id PK
    uuid customer_id FK
    uuid restaurant_id FK
    uuid rider_id FK
    jsonb items
    varchar status
    bigint total_cents
    varchar payment_status
    timestamptz eta
  }
  DISPATCH_OFFERS {
    uuid id PK
    uuid order_id FK
    uuid rider_id FK
    varchar status
    timestamptz expires_at
  }
  APP_USERS {
    uuid id PK
    varchar role
    uuid actor_id
    text password_hash
  }
  IDEMPOTENCY_KEYS {
    varchar idempotency_key PK
    uuid order_id FK
    char request_hash
  }
  OUTBOX_EVENTS {
    bigserial id PK
    varchar event_type
    jsonb payload
    timestamptz published_at
  }
  PROCESSED_WEBHOOKS {
    varchar event_id PK
    timestamptz processed_at
  }
  SUPPORT_TICKETS {
    uuid id PK
    uuid order_id FK
    varchar delay_type
    jsonb notes
  }
~~~

app_users stores login identity and role. actor_id points to a customer, restaurant, or rider record according to role; PostgreSQL does not use a polymorphic foreign key for actor_id. Order items are JSONB.

Current rider coordinates live in Redis, not PostgreSQL. rider_location_history exists in the base schema but the current location endpoint does not write to it. This avoids relational writes per ping in the demo but provides no durable location history.

## State machine and invariants

~~~mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant; payment completed
  ACCEPTED --> READY: restaurant
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: assigned rider
  PLACED --> CANCELLED: customer, restaurant, or admin
  ACCEPTED --> CANCELLED: customer, restaurant, or admin
  READY --> CANCELLED: customer or admin
~~~

Cancellation is rejected after pickup. Database states are pending, assigned, ready, picked_up, delivered, and cancelled; API values are PLACED, ACCEPTED, READY, PICKED_UP, DELIVERED, and CANCELLED. Rider assignment is separate from status: accepting an offer sets rider_id while the order remains READY until pickup.

Concurrency protections:

- Idempotency key and request hash are committed with the order.
- READY and its outbox event are committed together.
- Dispatch locks the order, then the candidate rider, before counting capacity.
- A partial unique index permits only one pending offer per order.
- Offer acceptance locks offer, order, and rider and rechecks expiry, assignment, and capacity.
- Once accepted, other pending offers for that order are expired.

## Support tool

POST /api/support/ask calls the database facts tool named get_order_facts. It reads order/payment facts and fresh rider location before answering. The current implementation is deterministic and does not call an external AI model. Delay labels DISPATCH, RESTAURANT, DELIVERY, and UNKNOWN are heuristic.

## Trade-offs and limits

- PostgreSQL stores durable order, offer, payment and support state. Redis handles frequent location writes and nearest-rider lookup.
- Redis GEO is simpler than PostGIS here but provides no road routing or traffic. ETA uses straight-line distance and an assumed speed.
- The PostgreSQL outbox avoids losing a dispatch intent when the order commits. Redis Streams feeds a consumer group; failures go to a dead-letter stream. A production worker should implement pending-message claiming and retention.
- Render runs API and worker in one web service for this demo. Production should scale them separately.
- Free Redis-compatible service state may be ephemeral. Production needs durable cache/queue, backups, monitoring, and operational limits.
- Payment is a mock and does not move money. Support is grounded in data but not an LLM.
- Batching, surge pricing, and rate limiting are not implemented.
- Tests and simulator are checks, not proof of 50,000 orders/day capacity. Production needs load tests, database tuning, backups, observability, rate limits and security review.
- Render assessment configuration enables mock payment and test actors. Replace those settings before production.
