# Contributing

1. Use Node.js 22 or newer and Docker Desktop with Linux containers.
2. Keep secrets in `.env`; never commit `.env` or real payment/customer data.
3. Keep OpenAPI definitions aligned with route behavior and update `docs/API.md` when contracts change.
4. Use integer cents for money and parameterized SQL for every database query.
5. Keep `ENABLE_TEST_HOOK` disabled outside local development.

## Local checks

Start the stack with Docker Compose and run `./scripts/windows-smoke-test.ps1` in PowerShell. The smoke script creates local dummy actors and an order.
