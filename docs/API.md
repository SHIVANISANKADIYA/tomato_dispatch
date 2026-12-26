# API quick reference

Swagger UI is served at `http://localhost:3000/docs`; the machine-readable OpenAPI file is `config/openapi.yaml` and `/openapi.json` returns it.

## Create an order

`POST /api/orders` requires an `Idempotency-Key` header. `total` and item `price` are integer cents.

```json
{
  "customer_id": "UUID from /api/eval/actors",
  "restaurant_id": "UUID from /api/eval/actors",
  "items": [{ "name": "Test meal", "quantity": 1, "price": 1500 }],
  "delivery_address": "123 Test Street",
  "lat": 40.7128,
  "lng": -74.006,
  "total": 1500
}
```

Other routes: `GET /api/orders/:id`, `POST /api/orders/:id/status`, `GET /api/orders/:id/track` (SSE), `POST /api/riders/:id/location`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept`, and `POST /api/payments/webhook`.

The test actor route is available only if `ENABLE_TEST_HOOK=true`. It accepts an optional `customer` object with `name`, `email`, and `phone`, used by the storefront demo checkout. The local Compose file enables it for development; turn it off before any public deployment.
