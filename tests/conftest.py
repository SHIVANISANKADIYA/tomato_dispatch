"""Starts a real redis-server and the API on spare ports, so races are real."""
import os
import socket
import subprocess
import sys
import tempfile
import time

import pytest
import requests

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SECRET = "whsec_aiopen_r2_test"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait(check, seconds=10):
    end = time.time() + seconds
    while time.time() < end:
        try:
            value = check()
            if value:
                return value
        except requests.RequestException:
            pass
        time.sleep(0.05)
    raise AssertionError("condition not met in time")


@pytest.fixture(scope="session")
def server():
    tmp = tempfile.mkdtemp()
    rport, port = free_port(), free_port()
    redis = subprocess.Popen(["redis-server", "--port", str(rport), "--save", "", "--appendonly", "no",
                              "--dir", tmp], stdout=subprocess.DEVNULL)
    env = {**os.environ, "DB_PATH": f"{tmp}/t.db", "REDIS_URL": f"redis://127.0.0.1:{rport}/0",
           "EVAL_MODE": "1", "PAYMENT_WEBHOOK_SECRET": SECRET, "OFFER_TIMEOUT_S": "2",
           "RIDER_STALE_S": "5", "ADMIN_EMAIL": "admin@test.local", "ADMIN_PASSWORD": "admin-password",
           "ANTHROPIC_API_KEY": ""}
    time.sleep(0.3)
    api = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--port", str(port),
                            "--log-level", "warning"], cwd=ROOT, env=env)
    base = f"http://127.0.0.1:{port}"
    wait(lambda: requests.get(base + "/health", timeout=1).ok)
    yield base
    api.terminate()
    redis.terminate()
    api.wait(5)
    redis.wait(5)
