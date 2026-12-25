import asyncio
import contextlib
import hashlib
import json
import logging
import random
import sqlite3
import time
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.applications import Starlette
from starlette.exceptions import HTTPException
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import HTMLResponse, JSONResponse
from starlette.routing import Route
from sse_starlette.sse import EventSourceResponse

from . import auth, db, dispatch, locations, openapi, orders, payments, realtime, support
from .config import settings
from .errors import ApiError, error_response
from .redis import Redis

MAX_BODY = 64 * 1024
redis: Redis = None


class Geo(BaseModel):
    lat: float = Field(ge=-85, le=85, allow_inf_nan=False)
    lng: float = Field(ge=-180, le=180, allow_inf_nan=False)


class Register(BaseModel):
    email: str = Field(min_length=3, max_length=200, pattern=r"^[^@\s]+@[^@\s]+$")
    password: str = Field(min_length=8, max_length=200)
    role: Literal["customer", "restaurant", "rider"]
    name: str = Field(default="", max_length=100)
    location: Optional[Geo] = None
    capacity: int = Field(default=2, ge=1, le=10)


class Login(BaseModel):
    email: str
    password: str = Field(max_length=200)


class Item(BaseModel):
    model_config = ConfigDict(extra="allow")
    name: str = Field(default="item", max_length=100)
    qty: int = Field(default=1, ge=1, le=100)
    price: float = Field(default=0, ge=0, le=100000, allow_inf_nan=False)


class NewOrder(BaseModel):
    restaurant_id: str
    items: list[Item] = Field(default_factory=list, max_length=100)
    total: Optional[float] = Field(default=None, ge=0, le=10_000_000, allow_inf_nan=False)
    delivery_location: Optional[Geo] = None


class Status(BaseModel):
    status: Literal["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"]


class Ask(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    order_id: Optional[str] = None


class Actors(BaseModel):
    riders: int = Field(default=0, ge=0, le=1000)
    restaurants: int = Field(default=0, ge=0, le=200)
    customers: int = Field(default=0, ge=0, le=1000)
    near: Geo
    rider_capacity: int = Field(default=2, ge=1, le=10)


async def body(request, model):
    try:
        return model.model_validate_json(await request.body() or b"{}")
    except ValidationError as e:
        details = [{"field": ".".join(map(str, x["loc"])), "message": x["msg"]} for x in e.errors()]
        raise ApiError(422, "VALIDATION_ERROR", "Invalid request body", details)


async def limit(key, rate=None, burst=None):
    """Fixed-window limiter in Redis."""
    rate, burst = rate or settings.rate_per_s, burst or settings.rate_burst
    window = max(1, int(burst / rate))
    name = f"rl:{key}:{int(time.time()) // window}"
    count, _ = await redis.pipeline(("INCR", name), ("EXPIRE", name, window + 1))
    if count > burst:
        raise ApiError(429, "RATE_LIMITED", "Too many requests")


async def user_for(request, *roles, **kw):
    user = auth.current_user(request, *roles, **kw)
    await limit(user["id"])
    return user


def create_user(role, email=None, password=None, name="", lat=None, lng=None, capacity=2):
    uid = auth.new_id(role[:4])
    db.run("INSERT INTO users VALUES(?,?,?,?,?,?,?,?)", uid, role, email,
           auth.hash_password(password) if password else None, name, lat, lng, capacity)
    return uid


async def register(request):
    await limit(f"register:{request.client.host}", 1, 30)
    d = await body(request, Register)
    if d.role == "restaurant" and not d.location:
        raise ApiError(422, "VALIDATION_ERROR", "A restaurant needs a location")
    try:
        uid = create_user(d.role, d.email.lower(), d.password, d.name,
                          d.location.lat if d.location else None,
                          d.location.lng if d.location else None, d.capacity)
    except sqlite3.IntegrityError:
        raise ApiError(409, "EMAIL_TAKEN", "Email already registered")
    return JSONResponse({"id": uid, "role": d.role, "token": auth.token_for(uid, d.role)}, 201)


async def login(request):
    await limit(f"login:{request.client.host}", 1, 20)
    d = await body(request, Login)
    u = db.one("SELECT * FROM users WHERE email=?", d.email.lower())
    if not u or not auth.check_password(d.password, u["password_hash"]):
        raise ApiError(401, "BAD_CREDENTIALS", "Wrong email or password")
    return JSONResponse({"id": u["id"], "role": u["role"], "token": auth.token_for(u["id"], u["role"])})


async def create_order(request):
    user = await user_for(request, "customer")
    key = request.headers.get("idempotency-key", "").strip()
    if not key or len(key) > 200:
        raise ApiError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header (1-200 chars)")
    d = await body(request, NewOrder)
    digest = hashlib.sha256(json.dumps(d.model_dump(), sort_keys=True).encode()).hexdigest()
    with db.tx():
        seen = db.one("SELECT * FROM idempotency WHERE customer_id=? AND key=?", user["id"], key)
        if seen:
            if seen["body_hash"] != digest:
                raise ApiError(422, "IDEMPOTENCY_KEY_REUSED", "Key was used with a different body")
            return JSONResponse(orders.to_json(orders.get(seen["order_id"])), 200)
        rest = db.one("SELECT * FROM users WHERE id=? AND role='restaurant'", d.restaurant_id)
        if not rest:
            raise ApiError(404, "NOT_FOUND", "Restaurant not found")
        # Prices are client-supplied because this service has no menu.
        computed = round(sum(i.qty * i.price for i in d.items), 2)
        if d.total is not None and computed and abs(d.total - computed) > 0.005:
            raise ApiError(422, "VALIDATION_ERROR", "total does not match the items")
        total = d.total if d.total is not None else computed
        drop = d.delivery_location or Geo(lat=rest["lat"] + 0.01, lng=rest["lng"] + 0.01)
        oid, now = auth.new_id("ord"), time.time()
        db.run("INSERT INTO orders VALUES(?,?,?,NULL,'PLACED','pending',?,?,?,?,?,?)", oid, user["id"],
               rest["id"], total, json.dumps([i.model_dump() for i in d.items]), drop.lat, drop.lng, now, now)
        db.run("INSERT INTO idempotency VALUES(?,?,?,?)", user["id"], key, digest, oid)
        orders.log(oid, "PLACED")
        created = orders.to_json(orders.get(oid))
    return JSONResponse(created, 201)


def visible_order(user, order_id):
    o = orders.get(order_id)
    if not orders.can_view(user, o):
        raise ApiError(404, "NOT_FOUND", "Order not found")
    return o


async def get_order(request):
    user = await user_for(request)
    return JSONResponse(orders.to_json(visible_order(user, request.path_params["id"])))


async def set_status(request):
    user = await user_for(request)
    d = await body(request, Status)
    o = orders.change_status(user, request.path_params["id"], d.status)
    if d.status == "READY":
        await dispatch.enqueue(redis, o["id"])  # the worker does the assigning
    return JSONResponse(orders.to_json(o))


async def track(request):
    user = await user_for(request, allow_query=True)
    order_id = request.path_params["id"]
    visible_order(user, order_id)

    async def stream():
        q = realtime.subscribe(order_id)  # subscribe first so nothing is missed
        try:
            snap = await orders.tracking(redis, orders.get(order_id))
            yield {"event": "snapshot", "data": json.dumps(snap)}
            status = snap["status"]
            while status not in orders.FINAL:
                try:
                    event, data = await asyncio.wait_for(q.get(), 5)
                except asyncio.TimeoutError:  # refresh ETA even without pings
                    event, data = "eta", {}
                snap = await orders.tracking(redis, orders.get(order_id))
                status = snap["status"]
                yield {"event": event, "data": json.dumps({**snap, **data})}
        finally:
            realtime.unsubscribe(order_id, q)

    return EventSourceResponse(stream(), ping=15)


def own_rider(user, rider_id):
    if user["role"] != "admin" and user["id"] != rider_id:
        raise ApiError(403, "FORBIDDEN", "Not your rider account")


async def rider_location(request):
    user = await user_for(request, "rider")
    rider_id = request.path_params["id"]
    own_rider(user, rider_id)
    d = await body(request, Geo)
    pos = await locations.ping(redis, rider_id, d.lat, d.lng)
    for row in db.all_("SELECT id FROM orders WHERE rider_id=? AND status NOT IN ('DELIVERED','CANCELLED')",
                       rider_id):
        if realtime.watched(row["id"]):
            realtime.publish(row["id"], "location", {"rider_location": {k: pos[k] for k in ("lat", "lng", "at")}})
    return JSONResponse({"ok": True})


async def offers(request):
    user = await user_for(request, "rider", "admin")
    rider_id = request.path_params["id"]
    own_rider(user, rider_id)
    rows = db.all_("SELECT id,order_id,expires_at FROM offers WHERE rider_id=? AND status='pending' "
                   "AND expires_at>=? ORDER BY created_at", rider_id, time.time())
    return JSONResponse({"offers": [{"offer_id": r["id"], "order_id": r["order_id"],
                                     "expires_at": r["expires_at"]} for r in rows]})


async def accept_offer(request):
    user = await user_for(request, "rider")
    rider_id = request.path_params["id"]
    own_rider(user, rider_id)
    try:
        o, _ = dispatch.accept(rider_id, request.path_params["offer_id"])
    except ApiError as e:
        if e.code == "OFFER_EXPIRED":  # move it on right away
            row = db.one("SELECT order_id FROM offers WHERE id=?", request.path_params["offer_id"])
            await dispatch.enqueue(redis, row["order_id"])
        raise
    return JSONResponse(orders.to_json(o))


async def webhook(request):
    raw = await request.body()
    payments.verify(request.headers.get("x-signature", ""), raw)
    return JSONResponse(payments.handle(raw))


async def ask(request):
    user = await user_for(request, "customer", "admin")
    d = await body(request, Ask)
    if d.order_id:
        o = visible_order(user, d.order_id)
    else:
        o = db.one("SELECT * FROM orders WHERE customer_id=? ORDER BY created_at DESC LIMIT 1", user["id"])
        if not o:
            return JSONResponse({"answer": "I can't find any order on your account.", "order_id": None,
                                 "status": None, "tool_calls": ["get_order_status"], "source": "rules"})
    snap = await orders.tracking(redis, o)
    return JSONResponse(await support.answer(d.question, orders.get(o["id"]), snap["eta_seconds"]))


async def delays(request):
    await user_for(request, "admin")
    rows = db.all_("SELECT * FROM orders WHERE status NOT IN ('DELIVERED','CANCELLED') ORDER BY created_at")
    result = [{"order_id": o["id"], "status": o["status"], "reason": support.classify(o)} for o in rows]
    summary = {}
    for r in result:
        summary[r["reason"]] = summary.get(r["reason"], 0) + 1
    return JSONResponse({"summary": summary, "orders": result})


async def eval_actors(request):
    if not settings.eval_mode:
        raise ApiError(404, "NOT_FOUND", "Not found")
    d = await body(request, Actors)

    def make(role, count, capacity=2):
        out = []
        for _ in range(count):
            lat = d.near.lat + random.uniform(-0.005, 0.005)
            lng = d.near.lng + random.uniform(-0.005, 0.005)
            uid = create_user(role, lat=lat, lng=lng, capacity=capacity)
            out.append({"id": uid, "token": auth.token_for(uid, role)})
        return out

    with db.tx():
        riders = make("rider", d.riders, d.rider_capacity)
        result = {"riders": [{**r, "capacity": d.rider_capacity} for r in riders],
                  "restaurants": make("restaurant", d.restaurants),
                  "customers": make("customer", d.customers)}
    return JSONResponse(result, 201)


async def docs(request):
    return HTMLResponse(openapi.DOCS_HTML)


async def spec(request):
    return JSONResponse(openapi.spec())


async def health(request):
    await redis.cmd("PING")
    return JSONResponse({"ok": True})


class BodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        size = 0

        async def limited():
            nonlocal size
            message = await receive()
            size += len(message.get("body", b""))
            if size > MAX_BODY:
                raise ApiError(413, "PAYLOAD_TOO_LARGE", "Request body too large")
            return message

        await self.app(scope, limited, send)


async def on_api_error(request, e):
    return error_response(e.status, e.code, e.message, e.details)


async def on_http_error(request, e):
    codes = {404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED"}
    return error_response(e.status_code, codes.get(e.status_code, "HTTP_ERROR"), e.detail, headers=e.headers)


async def on_crash(request, e):
    logging.getLogger("api").error("unhandled error", exc_info=e)
    return error_response(500, "INTERNAL_ERROR", "Something went wrong")


@contextlib.asynccontextmanager
async def lifespan(app):
    global redis
    db.init()
    redis = Redis(settings.redis_url)
    if settings.admin_email and settings.admin_password:
        if not db.one("SELECT 1 FROM users WHERE email=?", settings.admin_email.lower()):
            create_user("admin", settings.admin_email.lower(), settings.admin_password)
    tasks = [asyncio.create_task(dispatch.worker(redis)) for _ in range(settings.workers)]
    tasks.append(asyncio.create_task(dispatch.sweeper(redis)))
    yield
    for t in tasks:
        t.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await redis.close()


routes = [
    Route("/api/auth/register", register, methods=["POST"]),
    Route("/api/auth/login", login, methods=["POST"]),
    Route("/api/orders", create_order, methods=["POST"]),
    Route("/api/orders/{id}", get_order),
    Route("/api/orders/{id}/status", set_status, methods=["POST"]),
    Route("/api/orders/{id}/track", track),
    Route("/api/riders/{id}/location", rider_location, methods=["POST"]),
    Route("/api/riders/{id}/offers", offers),
    Route("/api/riders/{id}/offers/{offer_id}/accept", accept_offer, methods=["POST"]),
    Route("/api/payments/webhook", webhook, methods=["POST"]),
    Route("/api/support/ask", ask, methods=["POST"]),
    Route("/api/admin/delays", delays),
    Route("/api/eval/actors", eval_actors, methods=["POST"]),
    Route("/docs", docs),
    Route("/openapi.json", spec),
    Route("/health", health),
]

app = Starlette(
    routes=routes, lifespan=lifespan,
    middleware=[Middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"]),
                Middleware(BodyLimit)],
    exception_handlers={ApiError: on_api_error, HTTPException: on_http_error, Exception: on_crash},
)
