"""AI support. Facts come only from the tools below. With ANTHROPIC_API_KEY set, an
LLM picks tools and words the answer; the answer is then checked against the data
and replaced by a template if it states a status the order does not have."""
import asyncio
import json
import logging
import re
import time
import urllib.request

from . import db, orders
from .config import settings

log = logging.getLogger("support")

STATUS_TEXT = {
    "PLACED": "placed and waiting for the restaurant to accept it",
    "ACCEPTED": "accepted and being prepared",
    "READY": "ready at the restaurant",
    "PICKED_UP": "picked up and on the way to you",
    "DELIVERED": "delivered",
    "CANCELLED": "cancelled",
}
REASONS = {
    "PAYMENT_PENDING": "payment has not been confirmed",
    "RESTAURANT_ACCEPT_DELAY": "the restaurant has not accepted the order yet",
    "KITCHEN_DELAY": "the kitchen is taking longer than usual",
    "NO_RIDER_AVAILABLE": "no nearby rider has been available",
    "RIDER_NOT_RESPONDING": "riders offered this order did not accept in time",
    "PICKUP_DELAY": "the assigned rider has not picked it up yet",
    "TRANSIT_DELAY": "the trip to you is taking longer than usual",
    "NONE": "no delay is recorded",
}


def classify(o, now=None):
    now = now or time.time()
    events = db.all_("SELECT type,at FROM order_events WHERE order_id=? ORDER BY seq", o["id"])
    first = {}
    for e in events:
        first.setdefault(e["type"], e["at"])

    def age(name):
        return now - first[name] if name in first else 0

    status = o["status"]
    if status in orders.FINAL:
        return "NONE"
    if status == "PLACED":
        if age("PLACED") > 300:
            return "PAYMENT_PENDING" if o["payment_status"] != "paid" else "RESTAURANT_ACCEPT_DELAY"
    elif status == "ACCEPTED":
        if age("ACCEPTED") > 20 * 60:
            return "KITCHEN_DELAY"
    elif status == "READY" and not o["rider_id"]:
        if sum(e["type"] == "OFFER_TIMEOUT" for e in events) >= 2:
            return "RIDER_NOT_RESPONDING"
        if age("READY") > 120:
            return "NO_RIDER_AVAILABLE"
    elif status == "READY":
        if age("ASSIGNED") > 10 * 60:
            return "PICKUP_DELAY"
    elif status == "PICKED_UP":
        if age("PICKED_UP") > 30 * 60:
            return "TRANSIT_DELAY"
    return "NONE"


def facts(o, eta):
    return {"order_id": o["id"], "status": o["status"], "status_meaning": STATUS_TEXT[o["status"]],
            "payment_status": o["payment_status"], "rider_assigned": bool(o["rider_id"]),
            "eta_seconds": eta, "delay_reason": classify(o),
            "delay_explanation": REASONS[classify(o)],
            "minutes_since_placed": round((time.time() - o["created_at"]) / 60)}


def template(f, why):
    text = f"Order {f['order_id']} is {f['status_meaning']}."
    if why:
        text += (f" The recorded delay reason: {f['delay_explanation']}."
                 if f["delay_reason"] != "NONE" else " I don't see a recorded delay.")
    if f["eta_seconds"] is not None:
        text += f" Estimated arrival in about {max(1, round(f['eta_seconds'] / 60))} minutes."
    return text


CLAIMS = {  # phrases that assert a state -> statuses in which they are true
    r"\bdelivered\b": {"DELIVERED"},
    r"\bcancell?ed\b": {"CANCELLED"},
    r"\bpicked up\b|\bon (the|its) way\b|\bout for delivery\b": {"PICKED_UP"},
    r"\bbeing (prepared|cooked)\b|\bpreparing\b": {"ACCEPTED"},
}


def grounded(answer, status):
    text = answer.lower()
    return all(status in ok for pattern, ok in CLAIMS.items() if re.search(pattern, text))


def _post(payload):
    req = urllib.request.Request(settings.llm_url, json.dumps(payload).encode(), {
        "content-type": "application/json", "x-api-key": settings.llm_api_key,
        "anthropic-version": "2023-06-01"})
    with urllib.request.urlopen(req, timeout=15) as res:
        return json.load(res)


async def _llm(question, order_facts):
    tools = [{"name": "get_order_status", "description": "Real status, ETA and delay reason of the customer's order",
              "input_schema": {"type": "object", "properties": {}}}]
    system = ("You are a food delivery support agent. Always call get_order_status before answering. "
              "State only facts from the tool result. Never guess. Answer in at most 3 sentences.")
    messages = [{"role": "user", "content": question}]
    used = []
    for _ in range(3):
        reply = await asyncio.to_thread(_post, {"model": settings.llm_model, "max_tokens": 300,
                                                "system": system, "tools": tools, "messages": messages})
        calls = [b for b in reply["content"] if b["type"] == "tool_use"]
        if not calls:
            return " ".join(b["text"] for b in reply["content"] if b["type"] == "text").strip(), used
        messages.append({"role": "assistant", "content": reply["content"]})
        messages.append({"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": c["id"], "content": json.dumps(order_facts)} for c in calls]})
        used += [c["name"] for c in calls]
    return "", used


async def answer(question, o, eta):
    f = facts(o, eta)
    why = bool(re.search(r"why|late|delay|long|kyu|kyon|der\b", question.lower()))
    text, used, source = "", ["get_order_status"], "rules"
    if settings.llm_api_key:
        try:
            candidate, calls = await _llm(question, f)
            if candidate and calls and grounded(candidate, f["status"]):
                text, source = candidate, "llm"
        except Exception:
            log.exception("LLM call failed; using template")
    return {"answer": text or template(f, why), "order_id": o["id"], "status": o["status"],
            "eta_seconds": eta, "delay_reason": f["delay_reason"], "tool_calls": used, "source": source}
