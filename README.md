# Tomato Delivery Dispatch

Tomato Delivery Dispatch is a local full-stack demo for ordering tomatoes and tracking a delivery. The React storefront talks to an Express API. PostgreSQL stores orders, Redis queues dispatch work and relays live status events, and a worker assigns orders to riders.

## Start the full app on Windows

Install Docker Desktop with Linux containers enabled. From PowerShell in this folder, run:

```powershell
docker compose up --build
```

Open the storefront at [http://localhost:8080](http://localhost:8080). The frontend's Nginx server proxies `/api` and `/docs` to the API, so the browser uses one origin. The API health endpoint is [http://localhost:3000/health](http://localhost:3000/health), and Swagger UI is [http://localhost:3000/docs](http://localhost:3000/docs).

To stop the stack, press `Ctrl+C` or run `docker compose down` in another PowerShell window. To remove the local PostgreSQL volume and its data too, run `docker compose down -v`.

## Run the frontend in development mode

Keep the API, PostgreSQL, Redis, and dispatch worker running with Docker Compose. In a second PowerShell window, run:

```powershell
cd C:\Users\shiva\projects\tomato-delivery-dispatch\tomato-delivery-frontend
Copy-Item .env.example .env
npm install
$env:PORT = '3001'
npm start
```

Open [http://localhost:3001](http://localhost:3001). The frontend uses `REACT_APP_API_URL` from `.env`; the example points to the API at `http://localhost:3000/api`. The frontend-local `.npmrc` selects PowerShell for npm scripts on Windows. The frontend Docker build overrides this to `/bin/sh`.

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

1. Browse the sample tomato catalog and add items to the browser's local cart.
2. Enter delivery details and submit the demo checkout.
3. The checkout calls `POST /api/eval/actors` to create local demo restaurant and rider records plus a customer record using the submitted contact details. Compose enables this test-only endpoint.
4. The frontend sends `POST /api/orders` with an `Idempotency-Key`, UUID actor IDs, item prices in integer cents, an address, coordinates, and the total in integer cents.
5. PostgreSQL commits the order and an outbox event. The dispatch worker reads the event from Redis Streams and creates rider offers.
6. The tracking page fetches the order and listens to `GET /api/orders/:id/track` using Server-Sent Events.

Checkout is a demo: it creates a dispatch order and does not process a real payment. It uses a fixed sample coordinate for delivery. Do not expose the test actor endpoint or local secrets in a public deployment.

## API routes

- `POST /api/orders` — create an order; requires `Idempotency-Key`.
- `GET /api/orders/:id` — retrieve an order.
- `POST /api/orders/:id/status` — advance status through valid transitions.
- `GET /api/orders/:id/track` — stream live order updates.
- `POST /api/riders/:id/location` — update a rider location.
- `GET /api/riders/:id/offers` — list pending dispatch offers.
- `POST /api/riders/:id/offers/:offerId/accept` — accept an offer.
- `POST /api/payments/webhook` — accept a signed payment event.
- `POST /api/eval/actors` — create local demo actors when `ENABLE_TEST_HOOK=true`.

See [docs/API.md](docs/API.md) for request details and [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) for repository guidance. The machine-readable OpenAPI spec is in `config/openapi.yaml`.

## Local backend smoke flow

With the Docker Compose services running, open another PowerShell window in the project root and run:

```powershell
.\scripts\windows-smoke-test.ps1
```

## Notes for deployment

This project is a local development baseline. Before a public deployment, add customer and operator authentication, authorization, rate limits, production secret management, real payment provider verification, monitoring, and database backups. Disable `ENABLE_TEST_HOOK` outside local development.
