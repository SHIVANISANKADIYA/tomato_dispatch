# Tomato Delivery Dispatch

Full stack demo: React storefront, Express API, PostgreSQL, Redis, an asynchronous dispatch worker, and Server-Sent Events tracking.

## Live links

Storefront: https://tomato-dispatch-frontend.onrender.com/
API health: https://tomato-dispatch-api.onrender.com/health
API docs: https://tomato-dispatch-api.onrender.com/docs
OpenAPI JSON: https://tomato-dispatch-api.onrender.com/openapi.json
Public source: https://github.com/SHIVANISANKADIYA/tomato_dispatch

The API root / is not a web page and returns JSON NOT_FOUND. Open the storefront link to use the app.

## Feature status

| Feature | Status | Notes |
| --- | --- | --- |
| JWT and roles | Implemented | customer, restaurant, rider, admin; self-registration is customer-only. |
| Orders and idempotency | Implemented | Idempotency-Key required; legal transitions and pre-pickup cancellation. |
| Rider locations | Demo implemented | Redis GEO; no ping for 60 seconds means offline. |
| Dispatch | Implemented | Redis Streams worker, nearest eligible rider, 30-second offer, DB capacity locks. |
| Live tracking | Implemented | SSE and location/ETA events; ETA is straight-line estimate. |
| Payments | Mock only | Signed, idempotent webhook. No real money or cards. |
| Support | Deterministic rules | Tool name get_order_facts; no external LLM. |
| Race test and simulator | Included | See tests/integration and scripts. |
| Batching, surge, rate limit | Not implemented | Outside current demo scope. |

This assessment/demo deployment is not production-ready. The Render test actor hook is enabled and payments are mocked. Do not use real customer or payment data.

## Windows setup

Requirements: Docker Desktop with Linux containers and Docker Compose v2.

~~~powershell
Copy-Item .env.example .env
notepad .env
~~~

Set JWT_SECRET to at least 32 random bytes, ADMIN_EMAIL, and a private ADMIN_PASSWORD of at least 12 characters. Generate a JWT secret with:

~~~powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
~~~

Keep .env private; it is ignored by Git. The checked-in .env.example contains placeholders only.

Start from the repository root:

~~~powershell
docker compose up --build
~~~

Open the storefront at http://localhost:8080. API health is http://localhost:3000/health and Swagger UI is http://localhost:3000/docs. OpenAPI JSON is http://localhost:3000/openapi.json. Nginx proxies /api and /docs to the API. Stop with Ctrl+C or docker compose down. To also remove local database data, use docker compose down -v.

For the React development server, keep API and dependencies in Docker, then open another PowerShell window:

~~~powershell
cd tomato-delivery-frontend
npm ci
$env:PORT = '3001'
npm start
~~~

Open http://localhost:3001. React proxies /api to http://localhost:3000.

## Test logins

There are no shared hard-coded passwords in the repository.

- Customer: create through /register or POST /api/auth/register; password must be 12+ characters.
- Local admin: use ADMIN_EMAIL and ADMIN_PASSWORD from your ignored .env.
- Render admin: use the private values you entered in Render. They are not in Git.
- Rider: an admin creates the account at /admin/riders. The temporary password is shown once.
- Test actors: POST /api/eval/actors returns role JWTs only when ENABLE_TEST_HOOK=true. This is enabled for the assessment deployment and must be disabled for production.

A fresh database has no restaurant seed. The assessment test actor endpoint can create demo restaurants, customers, and riders.

## API routes

Swagger UI is at /docs; OpenAPI source is config/openapi.yaml. Protected routes need Authorization: Bearer <JWT>. Error body is consistently {"error":{"code":"...","message":"..."}}.

| Method | Path |
| --- | --- |
| POST | /api/auth/register |
| POST | /api/auth/login |
| GET | /api/auth/me |
| POST | /api/orders |
| POST | /api/orders/:id/status |
| GET | /api/orders/:id |
| GET | /api/orders/:id/track |
| POST | /api/riders/:id/location |
| GET | /api/riders/:id/offers |
| POST | /api/riders/:id/offers/:offerId/accept |
| POST | /api/payments/webhook |
| POST | /api/payments/mock/charge |
| POST | /api/support/ask |
| GET | /api/support/delays |
| POST | /api/support/orders/:id/classify-delay |
| POST | /api/eval/actors |

POST /api/orders requires Idempotency-Key. Prices and total are integer cents. API order statuses are PLACED, ACCEPTED, READY, PICKED_UP, DELIVERED, CANCELLED. Restaurant acceptance requires successful payment. Customers may cancel before pickup; restaurants may cancel before READY.

The support route calls the database facts tool by the exact name get_order_facts. It reads real order and fresh rider-location data. Current answers and delay classification use deterministic rules, not an external LLM.

GET /api/orders/:id/track is SSE. It sends initial_state plus assignment, status, location, and delivery events. Browser EventSource uses a JWT token query parameter because it cannot set Authorization. Do not share tracking URLs because they contain an access token.

Webhook header format: X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>. Requests older than five minutes fail. Event IDs are processed idempotently.

The automated assessment contract uses these exact payload fields:

~~~json
{
  "riders": 1,
  "restaurants": 1,
  "customers": 1,
  "near": {"lat": 40.7128, "lng": -74.006},
  "rider_capacity": 2
}
~~~

POST /api/eval/actors returns riders, restaurants, and customers arrays. Each rider has id, token, and capacity; each restaurant and customer has id and token. GET /api/riders/:id/offers returns {"offers":[{"offer_id":"...","order_id":"..."}]}. Order responses include id, status, and total.

The payment event body is {"id":"event-id","type":"payment.succeeded","data":{"order_id":"UUID","amount":1500}}. Sign the exact raw JSON bytes as described above. The required tool name for order facts remains get_order_facts.

## Verification

Start Docker Compose first, then from the repository root:

~~~powershell
node --test tests/integration/dispatch-races.test.js
python scripts/simulate.py --orders 4 --riders 2 --duration 2
python scripts/simulate.py
~~~

The simulator defaults to 200 orders and 100 moving riders. Local runs are not a production capacity certification.

## Render

render.yaml describes a static frontend, API web service, Redis-compatible Key Value, and PostgreSQL database. Both app services deploy from the public GitHub main branch after pushes. Check each Render Deploys page and wait for Live. The frontend gets the API URL from Render.

Render generates JWT_SECRET. Enter ADMIN_EMAIL and ADMIN_PASSWORD privately in Render. The Blueprint sets the assessment webhook test value and enables test actors and mock payments. Free Render services may sleep and database/cache persistence is limited; check current plan terms. This is for sharing and testing, not production.

## Structure

~~~text
ARCHITECTURE.md             design, data model, trade-offs
config/openapi.yaml         OpenAPI specification
database/init               base PostgreSQL schema
database/migrations         account, dispatch, support changes
docker                      API image
docs/API.md                 API quick reference
scripts                     smoke flow, simulator, Render process runner
src/api                     API routes, auth, database, Redis
src/realtime                SSE gateway
src/workers                 dispatch worker
tests/integration           dispatch race test
tomato-delivery-frontend    React storefront and Nginx image
docker-compose.yml          local services
render.yaml                 Render Blueprint
.env.example                local environment template
~~~

The repository also has an older Python implementation in app/. The deployed app and current Compose stack use the Node API in src/.

## AI usage log

OpenAI Codex/ChatGPT assisted with implementation, debugging, and deployment configuration.
