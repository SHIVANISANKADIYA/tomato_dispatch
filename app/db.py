"""SQLite is the source of truth. All calls are short and synchronous, and every
multi-step change runs inside BEGIN IMMEDIATE, which takes the write lock first."""
import sqlite3
from contextlib import contextmanager

from .config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('customer','restaurant','rider','admin')),
  email TEXT UNIQUE, password_hash TEXT, name TEXT, lat REAL, lng REAL,
  capacity INTEGER NOT NULL DEFAULT 2 CHECK(capacity > 0));
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, restaurant_id TEXT NOT NULL,
  rider_id TEXT, status TEXT NOT NULL, payment_status TEXT NOT NULL DEFAULT 'pending',
  total REAL NOT NULL CHECK(total >= 0), items TEXT NOT NULL,
  drop_lat REAL, drop_lng REAL, created_at REAL NOT NULL, updated_at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS orders_rider ON orders(rider_id, status);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE TABLE IF NOT EXISTS order_events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, type TEXT NOT NULL, at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS events_order ON order_events(order_id);
CREATE TABLE IF NOT EXISTS offers(
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, rider_id TEXT NOT NULL,
  status TEXT NOT NULL, created_at REAL NOT NULL, expires_at REAL NOT NULL);
-- Database-level guard: an order can have only one live offer.
CREATE UNIQUE INDEX IF NOT EXISTS one_live_offer ON offers(order_id) WHERE status IN ('pending','accepted');
CREATE INDEX IF NOT EXISTS offers_rider ON offers(rider_id, status);
CREATE TABLE IF NOT EXISTS idempotency(
  customer_id TEXT NOT NULL, key TEXT NOT NULL, body_hash TEXT NOT NULL, order_id TEXT NOT NULL,
  PRIMARY KEY(customer_id, key));
CREATE TABLE IF NOT EXISTS payment_events(id TEXT PRIMARY KEY, order_id TEXT NOT NULL, at REAL NOT NULL);
"""

_conn = None


def init():
    global _conn
    _conn = sqlite3.connect(settings.db_path, isolation_level=None, timeout=5, check_same_thread=False)
    _conn.row_factory = sqlite3.Row
    _conn.execute("PRAGMA journal_mode=WAL")
    _conn.execute("PRAGMA synchronous=NORMAL")
    _conn.executescript(SCHEMA)


def one(sql, *args):
    return _conn.execute(sql, args).fetchone()


def all_(sql, *args):
    return _conn.execute(sql, args).fetchall()


def run(sql, *args):
    return _conn.execute(sql, args)


@contextmanager
def tx():
    """Never `await` inside this block."""
    _conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        _conn.execute("ROLLBACK")
        raise
    else:
        _conn.execute("COMMIT")
