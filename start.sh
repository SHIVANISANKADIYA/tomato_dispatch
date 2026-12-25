#!/bin/sh
# Starts a local Redis unless an external REDIS_URL is given, then the API (one process).
if [ -z "$REDIS_URL" ]; then
  redis-server --daemonize yes --save "" --appendonly no
  sleep 1
fi
exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}" --workers 1
