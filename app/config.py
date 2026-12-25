import os


def _flag(name, default="0"):
    return os.getenv(name, default).strip().lower() in ("1", "true", "yes", "on")


class Settings:
    db_path = os.getenv("DB_PATH", "tomato.db")
    redis_url = os.getenv("REDIS_URL", "redis://127.0.0.1:6379/0")
    jwt_secret = os.getenv("JWT_SECRET", "")
    webhook_secret = os.getenv("PAYMENT_WEBHOOK_SECRET", "")
    webhook_tolerance = int(os.getenv("WEBHOOK_TOLERANCE_S", "300"))
    eval_mode = _flag("EVAL_MODE")
    admin_email = os.getenv("ADMIN_EMAIL", "")
    admin_password = os.getenv("ADMIN_PASSWORD", "")

    offer_timeout = float(os.getenv("OFFER_TIMEOUT_S", "30"))
    rider_stale = float(os.getenv("RIDER_STALE_S", "60"))
    radius_km = float(os.getenv("DISPATCH_RADIUS_KM", "5"))
    workers = int(os.getenv("DISPATCH_WORKERS", "4"))
    batching = _flag("BATCHING")

    rate_per_s = float(os.getenv("RATE_LIMIT_PER_S", "50"))
    rate_burst = int(os.getenv("RATE_LIMIT_BURST", "200"))

    llm_api_key = os.getenv("ANTHROPIC_API_KEY", "")
    llm_url = os.getenv("LLM_URL", "https://api.anthropic.com/v1/messages")
    llm_model = os.getenv("LLM_MODEL", "claude-haiku-5-5")


settings = Settings()
if not settings.jwt_secret:
    # Random per boot: safe default, but tokens do not survive a restart.
    settings.jwt_secret = os.urandom(32).hex()
