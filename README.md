# Tomato Delivery Dispatch API

Express API for order creation, rider dispatch offers, payment webhooks and live tracking. It uses PostgreSQL for durable records and an outbox, Redis Streams for dispatch, Redis for hot state, and Redis Pub/Sub to fan out SSE events between API instances.

This repository follows the requested top-level `src`, `config`, `docker`, `tests` and `docs` layout. Since the pasted code is a backend API, it uses `src/api`, `src/workers` and `src/realtime`; there is no frontend `webpack.config.js`, `components` or `pages` folder to build.

This repository is a runnable local development baseline. The included test actor endpoint and local credentials are for local development only. Before a public deployment, add authentication/authorization, rate limits, secret management, provider-specific webhook verification, monitoring and backups. Failed dispatch jobs are written to the `dispatch:dead-letter` Redis stream for operator review. Do not expose `ENABLE_TEST_HOOK=true` publicly.

## Windows quick start (recommended)

Install and start Docker Desktop for Windows with Linux containers. Docker Desktop includes Docker Compose. Open PowerShell in this folder and run:

```powershell
docker compose up --build
```

Wait until PostgreSQL and Redis are healthy. In a second PowerShell window, from this folder, run the sample flow:

```powershell
.\scripts\windows-smoke-test.ps1
```

Open Swagger UI at [http://localhost:3000/docs](http://localhost:3000/docs) and health status at [http://localhost:3000/health](http://localhost:3000/health).

Stop the containers with `Ctrl+C`, or run `docker compose down` in another PowerShell window. To erase the local PostgreSQL data volume too, run `docker compose down -v` (this deletes local database data).

## Run without Docker

You still need PostgreSQL and Redis running locally. In PowerShell:

```powershell
Copy-Item config/.env.example .env
npm install
```

Edit `.env` if your local database credentials differ. Then use two PowerShell windows:

```powershell
npm start
```

```powershell
npm run worker
```

The schema is automatically created only by the supplied Docker Compose initialization on a fresh database volume. For a non-Docker database, apply `database/init/001_schema.sql` once using `psql` or a database client.

## Included endpoints

- `POST /api/orders` — create an order; requires `Idempotency-Key`.
- `GET /api/orders/:id` — retrieve an order.
- `POST /api/orders/:id/status` — advance status through valid transitions.
- `GET /api/orders/:id/track` — Server-Sent Events stream.
- `POST /api/riders/:id/location` — rider location ping.
- `GET /api/riders/:id/offers` — pending dispatch offers.
- `POST /api/riders/:id/offers/:offerId/accept` — accept an offer.
- `POST /api/payments/webhook` — signed payment event.
- `POST /api/eval/actors` — local test data; only when `ENABLE_TEST_HOOK=true`.

Money values are integer cents. See [API details](docs/API.md) and [contribution notes](docs/CONTRIBUTING.md).

## Existing Python implementation

The original Python/Starlette implementation from the repository's `main` branch is retained in `app/`, with its dependency files and tests. Its original usage notes are available in [docs/python-backend-legacy.md](docs/python-backend-legacy.md). The Node.js/Express implementation described above is the primary quick-start for this branch.
