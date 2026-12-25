import asyncio

from app import db, support
from app.config import settings


def test_grounding_check():
    assert support.grounded("Your order is being prepared.", "ACCEPTED")
    assert not support.grounded("Your order is on its way!", "ACCEPTED")
    assert not support.grounded("It was delivered.", "PICKED_UP")


def test_llm_tool_loop_and_hallucination_fallback(monkeypatch, tmp_path):
    """Fake LLM: no network. It calls the tool, then answers."""
    monkeypatch.setattr(settings, "db_path", str(tmp_path / "s.db"))
    monkeypatch.setattr(settings, "llm_api_key", "fake")
    db.init()
    order = {"id": "o1", "status": "ACCEPTED", "payment_status": "paid", "rider_id": None, "created_at": 0}

    def fake(text):
        def post(payload):
            if len(payload["messages"]) == 1:
                return {"content": [{"type": "tool_use", "id": "t1", "name": "get_order_status", "input": {}}]}
            return {"content": [{"type": "text", "text": text}]}
        return post

    monkeypatch.setattr(support, "_post", fake("The kitchen is preparing your food."))
    assert asyncio.run(support.answer("where?", order, 600))["source"] == "llm"
    monkeypatch.setattr(support, "_post", fake("Your order has been delivered."))
    result = asyncio.run(support.answer("where?", order, 600))
    assert result["source"] == "rules" and "being prepared" in result["answer"]


def test_batching_prefers_rider_with_nearby_order_from_same_restaurant(monkeypatch, tmp_path):
    from app import dispatch
    monkeypatch.setattr(settings, "db_path", str(tmp_path / "b.db"))
    db.init()
    db.run("INSERT INTO orders VALUES('o1','c','rest','busy','READY','paid',1,'[]',10.0,20.0,0,0)")
    new = {"restaurant_id": "rest", "drop_lat": 10.001, "drop_lng": 20.0}
    assert dispatch._batch_first(new, [("idle", 0.1), ("busy", 0.5)])[0][0] == "busy"
    far = {"restaurant_id": "rest", "drop_lat": 11.0, "drop_lng": 20.0}
    assert dispatch._batch_first(far, [("idle", 0.1), ("busy", 0.5)])[0][0] == "idle"
