# Tomato Delivery Dispatch

Tomato Delivery Dispatch is a local full-stack demo for ordering tomatoes and tracking a delivery. The React storefront talks to an Express API. PostgreSQL stores orders, Redis queues dispatch work and relays live status events, and a worker assigns orders to riders.

## Start the full app on Windows

Install Docker Desktop with Linux containers enabled. Create the project-root `.env` file from the example and set a private JWT secret plus admin credentials. `JWT_SECRET` must have at least 32 bytes; `ADMIN_PASSWORD` must have at least 12 characters. Keep `.env` out of Git.

```powershell
Copy-Item config/.env.example .env
notepad .env
```

From PowerShell in this folder, start the full stack:

```powershell
docker compose up --build
```

Open the storefront at [http://localhost:8080](http://localhost:8080). The frontend's Nginx server proxies `/api` and `/docs` to the API, so the browser uses one origin. The API health endpoint is [http://localhost:3000/health](http://localhost:3000/health), and Swagger UI is [http://localhost:3000/docs](http://localhost:3000/docs).

To stop the stack, press `Ctrl+C` or run `docker compose down` in another PowerShell window. To remove the local PostgreSQL volume and its data too, run `docker compose down -v`.

## Run the frontend in development mode

Keep the API, PostgreSQL, Redis, and dispatch worker running with Docker Compose. In a second PowerShell window, run:

```powershell
cd C:\Users\shiva\projects\tomato-delivery-dispatch\tomato-delivery-frontend
npm install
$env:PORT = '3001'
npm start
```

Open [http://localhost:3001](http://localhost:3001). React proxies `/api` requests to the backend at `http://localhost:3000`, so the frontend does not need a separate `.env` file. Keep backend secrets and admin settings in the project-root `.env` file beside `docker-compose.yml`. The frontend-local `.npmrc` selects PowerShell for npm scripts on Windows. The frontend Docker build overrides this to `/bin/sh`.

## Project layout

```text
tomato-delivery-dispatch/
├── config/                    API environment example and OpenAPI specification
├── database/init/             PostgreSQL schema
├── docker/                    Node API image
├── docs/                      API reference and contribution notes
├── scripts/                   Windows API smoke flow
├── src/api/                   Express API, database and Redis modules
├── src/realtime/              Server-Sent Events relay
├── src/workers/               Dispatch worker
├── tests/                     Backend test fixtures and test folders
├── tomato-delivery-frontend/  React storefront and Nginx image
└── docker-compose.yml         PostgreSQL, Redis, API, worker, and frontend
```

The repository also retains the earlier Python implementation in `app/` with its dependency files and `start.sh`. The Docker Compose app and the storefront documented here use the Node.js backend in `src/`.

## Frontend and API flow

1. Create a customer account from **Sign up**, or sign in from **Sign in**. Registration issues a 24-hour JWT.
2. Browse the sample tomato catalog and add items to the browser's local cart.
3. Enter delivery details and submit the demo checkout.
4. The checkout calls `POST /api/eval/actors` to create local demo restaurant and rider records, then calls `POST /api/orders` with the signed-in customer JWT and an `Idempotency-Key`.
5. PostgreSQL commits the order and an outbox event. The dispatch worker reads the event from Redis Streams and creates rider offers.
6. The tracking page fetches the customer's order with its JWT and listens to `GET /api/orders/:id/track` using Server-Sent Events.

Checkout is a demo: it creates a dispatch order and does not process a real payment. It uses a fixed sample coordinate for delivery. Do not expose the test actor endpoint or local secrets in a public deployment.

## Registering and using a real rider

1. Sign in with the admin email and password configured in `.env`.
2. Open `http://localhost:8080/admin/riders`, choose an existing restaurant, and enter the rider's name, email, and phone number.
3. Copy the generated temporary password and share it with the rider privately. The app shows it only once.
4. The rider signs in at `http://localhost:8080/login` on their phone. They are sent to `/rider`, tap **Start sharing location**, and allow GPS access.
5. Keep the page open during deliveries. The phone's coordinates are sent to the authenticated rider location API; order tracking receives updates over SSE.

Phone number is contact information; the rider signs in with email and the temporary password. Browser GPS requires HTTPS (localhost is allowed), permission, and an active page. Background and battery settings can pause updates. The admin screen requires at least one restaurant record.

## API routes

- `POST /api/auth/register` — self-register a customer and receive a JWT.
- `POST /api/auth/login` — verify credentials and receive a JWT.
- `GET /api/auth/me` — return the authenticated account and role.
- `POST /api/orders` — create an order as the authenticated customer; requires `Idempotency-Key`.
- `GET /api/orders/:id` — retrieve an order as its customer, restaurant, assigned rider, or admin.
- `POST /api/orders/:id/status` — request a status transition allowed for the authenticated role.
- `GET /api/orders/:id/track` — stream updates for an accessible order; EventSource uses the `token` query parameter.
- `POST /api/riders/:id/location` — update the signed-in rider's location.
- `GET /api/riders/:id/offers` — list the signed-in rider's pending offers.
- `POST /api/riders/:id/offers/:offerId/accept` — accept an offer as that rider.
- `POST /api/payments/webhook` — accept a signed payment event.
- `POST /api/eval/actors` — create local demo actors when `ENABLE_TEST_HOOK=true`.

Protected API routes require `Authorization: Bearer <JWT>`. Customer self-registration is public; it cannot create restaurant, rider, or admin accounts. Local demo actors receive role-scoped JWTs from the test-only actor endpoint. The admin account is bootstrapped from `ADMIN_EMAIL` and `ADMIN_PASSWORD` at API startup.

See [docs/API.md](docs/API.md) for request details and [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for repository guidance. The machine-readable OpenAPI spec is in `config/openapi.yaml`.

## Local backend smoke flow

With the Docker Compose services running, open another PowerShell window in the project root and run:

```powershell
.\scripts\windows-smoke-test.ps1
```

## Deploy a test copy on Render

The root `render.yaml` Blueprint creates a React static site, Node API, Redis-compatible Key Value service, and PostgreSQL database. The API runs the dispatch queue consumer alongside the HTTP server so the complete test stack fits Render's free web service plan.

In Render, choose **New > Blueprint**, connect `SHIVANISANKADIYA/tomato_dispatch`, and use the `main` branch. When prompted, set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` (at least 12 characters). Render generates `JWT_SECRET`; the webhook uses the assessment test secret and the test actor route is enabled for this assessment deployment. Set the admin email and password in Render, not in Git.

The free Render PostgreSQL database expires 30 days after creation. Free Key Value is in-memory and can lose queued/cache data after a restart. This Blueprint is intended for sharing and testing, not production. Upgrade the database and Key Value plan for persistent use. Render static sites and web services receive HTTPS URLs, which the rider phone GPS page requires.

## Notes for deployment

This project is a local development baseline. Before a public deployment, add customer and operator authentication, authorization, rate limits, production secret management, real payment provider verification, monitoring, and database backups. Disable `ENABLE_TEST_HOOK` outside local development.


## Order lifecycle and support

Orders move through pending (placed) ? assigned (accepted) ? ready ? picked_up ? delivered. Customers can cancel an order before pickup; restaurants can cancel before pickup. Cancellation invalidates pending dispatch offers. Restaurant acceptance is blocked until a verified payment succeeds.

Rider location pings are kept in Redis GEO and expire from availability after 60 seconds without a ping. Ready orders are offered to the nearest eligible rider within DISPATCH_RADIUS_KM. Each offer expires after 30 seconds, then the dispatcher tries another rider. PostgreSQL stores offers and serializes capacity reservations.

Authenticated clients can subscribe at /api/orders/{id}/track; status and rider-location events include a recalculated ETA when a rider is assigned. POST /api/support/ask answers using a database order-facts tool and only reports fields present in the order. Admins can query /api/support/delays and store a classification with /api/support/orders/{id}/classify-delay.

Set WEBHOOK_SECRET (or PAYMENT_WEBHOOK_SECRET) to the same secret used by the mock payment sender. Payment webhook bodies must include the order total in integer cents, and signatures cover the exact raw request bytes.


## Dispatch integration verification

Start the Compose stack with docker compose up -d --build, then run the race integration test with npm run test:integration. It uses the local ENABLE_TEST_HOOK endpoint to create isolated actors, races idempotent order creation, fills two riders to capacity, and retries concurrent offer acceptance.

The 200-order / 100-rider simulator targets the Node API on port 3000 by default:

    python scripts/simulate.py

Use python scripts/simulate.py --orders 4 --riders 2 --duration 2 for a short run. The simulator uses the local Compose webhook secret by default; set WEBHOOK_SECRET if the API is configured with another value.


## Frontend payment and tracking

The checkout page uses the authenticated local mock payment provider at POST /api/payments/mock/charge. The provider signs and sends the existing payment webhook; it does not collect card details or charge real money. Set ENABLE_MOCK_PAYMENTS=true to enable this local demo route.

The tracking page listens for initial state, status, assignment, and location_update SSE events. It renders the rider coordinates, a map link, last ping time, and the latest ETA. Rider clients must post location pings regularly for the coordinates and ETA to move.
