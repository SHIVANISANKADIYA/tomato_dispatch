def _obj(props, required=()):
    return {"type": "object", "properties": props, "required": list(required)}


S, N, I = {"type": "string"}, {"type": "number"}, {"type": "integer"}
GEO = _obj({"lat": N, "lng": N}, ["lat", "lng"])

ROUTES = [  # method, path, summary, needs auth, request body
    ("post", "/api/auth/register", "Register a customer, restaurant or rider", False,
     _obj({"email": S, "password": S, "role": {"enum": ["customer", "restaurant", "rider"]}, "name": S,
           "location": GEO, "capacity": I}, ["email", "password", "role"])),
    ("post", "/api/auth/login", "Log in and get a JWT", False, _obj({"email": S, "password": S}, ["email", "password"])),
    ("post", "/api/orders", "Create an order (customer)", True,
     _obj({"restaurant_id": S, "items": {"type": "array", "items": _obj({"name": S, "qty": I, "price": N})},
           "total": N, "delivery_location": GEO}, ["restaurant_id"])),
    ("get", "/api/orders/{id}", "Get an order", True, None),
    ("post", "/api/orders/{id}/status", "Change order status", True,
     _obj({"status": {"enum": ["ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"]}}, ["status"])),
    ("get", "/api/orders/{id}/track", "SSE stream: snapshot, status, payment, location events (?token= allowed)", True, None),
    ("post", "/api/riders/{id}/location", "Rider location ping", True, GEO),
    ("get", "/api/riders/{id}/offers", "Pending offers for a rider", True, None),
    ("post", "/api/riders/{id}/offers/{offerId}/accept", "Accept an offer", True, None),
    ("post", "/api/payments/webhook", "Payment webhook (X-Signature header)", False,
     _obj({"id": S, "type": S, "data": _obj({"order_id": S, "amount": N})}, ["id", "type", "data"])),
    ("post", "/api/support/ask", "Ask where an order is or why it is late", True,
     _obj({"question": S, "order_id": S}, ["question"])),
    ("get", "/api/admin/delays", "Delay reasons of active orders (admin)", True, None),
    ("post", "/api/eval/actors", "Create test actors (only when EVAL_MODE=1)", False,
     _obj({"riders": I, "restaurants": I, "customers": I, "near": GEO, "rider_capacity": I}, ["near"])),
]


def spec():
    paths = {}
    for method, path, summary, secured, body in ROUTES:
        op = {"summary": summary, "responses": {
            "2XX": {"description": "Success"},
            "4XX": {"description": "Error", "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/Error"}}}}}}
        params = [{"name": p, "in": "path", "required": True, "schema": S}
                  for p in ("id", "offerId") if "{%s}" % p in path]
        if path == "/api/orders" and method == "post":
            params.append({"name": "Idempotency-Key", "in": "header", "required": True, "schema": S})
        if path.endswith("webhook"):
            params.append({"name": "X-Signature", "in": "header", "required": True, "schema": S})
        op["parameters"] = params
        if secured:
            op["security"] = [{"bearer": []}]
        if body:
            op["requestBody"] = {"required": True, "content": {"application/json": {"schema": body}}}
        paths.setdefault(path, {})[method] = op
    return {"openapi": "3.0.3", "info": {"title": "Tomato Dispatch API", "version": "1.0.0"}, "paths": paths,
            "components": {"securitySchemes": {"bearer": {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}},
                           "schemas": {"Error": _obj({"error": _obj({"code": S, "message": S})})}}}


DOCS_HTML = """<!doctype html><html><head><meta charset="utf-8"><title>Tomato API docs</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css"></head>
<body><div id="ui"></div><script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url:"/openapi.json",dom_id:"#ui"})</script></body></html>"""
