import hashlib
import hmac
import os
import time
import uuid

import jwt

from . import db
from .config import settings
from .errors import ApiError


def new_id(prefix):
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def hash_password(password, salt=None):
    salt = salt or os.urandom(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"{salt.hex()}:{digest.hex()}"


def check_password(password, stored):
    salt = bytes.fromhex(stored.split(":")[0])
    return hmac.compare_digest(hash_password(password, salt), stored)


def token_for(user_id, role):
    now = int(time.time())
    return jwt.encode({"sub": user_id, "role": role, "iat": now, "exp": now + 86400},
                      settings.jwt_secret, algorithm="HS256")


def current_user(request, *roles, allow_query=False):
    header = request.headers.get("authorization", "")
    token = header[7:] if header.lower().startswith("bearer ") else ""
    if not token and allow_query:  # EventSource cannot set headers
        token = request.query_params.get("token", "")
    if not token:
        raise ApiError(401, "UNAUTHENTICATED", "Bearer token required")
    try:
        claims = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"],
                            options={"require": ["sub", "exp"]})
    except jwt.PyJWTError:
        raise ApiError(401, "UNAUTHENTICATED", "Invalid or expired token")
    user = db.one("SELECT * FROM users WHERE id=?", claims["sub"])
    if not user:
        raise ApiError(401, "UNAUTHENTICATED", "Unknown user")
    if roles and user["role"] not in roles:
        raise ApiError(403, "FORBIDDEN", f"Requires role: {', '.join(roles)}")
    return user
