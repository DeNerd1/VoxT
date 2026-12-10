"""Passwords, sessions and the logged-in user."""
from __future__ import annotations
import hashlib
import hmac
import re
import secrets
import time
from collections import defaultdict, deque

from aiohttp import web

from .db import Database, now

SESSION_COOKIE = "voxt_session"
SESSION_DAYS = 30
PBKDF2_ITERATIONS = 240_000
USERNAME_RE = re.compile(r"^[a-zA-Z0-9_]{3,20}$")


def hash_password(password: str, salt: str | None = None) -> tuple[str, str]:
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), PBKDF2_ITERATIONS)
    return digest.hex(), salt


def verify_password(password: str, stored_hash: str, salt: str) -> bool:
    candidate, _ = hash_password(password, salt)
    return hmac.compare_digest(candidate, stored_hash)


def create_session(db: Database, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    db.run("INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
           (token, user_id, now(), now() + SESSION_DAYS * 86400))
    return token


def user_from_request(request: web.Request) -> dict | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    db: Database = request.app["db"]
    return db.one(
        "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?",
        (token, now()))


def is_https(request: web.Request) -> bool:
    """True for direct https, or https ended at a proxy/load balancer in front of us."""
    return request.secure or request.headers.get("X-Forwarded-Proto", "").split(",")[0].strip() == "https"


def set_session_cookie(request: web.Request, response: web.Response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE, token,
        max_age=SESSION_DAYS * 86400,
        httponly=True,
        samesite="Lax",
        secure=is_https(request),
        path="/",
    )


def public_user(u: dict) -> dict:
    """Fields safe to show to other users."""
    return {"id": u["id"], "username": u["username"], "displayName": u["display_name"], "lang": u["lang"]}


def private_user(u: dict) -> dict:
    """Fields for the user themself."""
    return {**public_user(u), "speechRate": u["speech_rate"], "geminiKey": u["gemini_key"],
            "allowRequests": bool(u.get("allow_requests", 1))}


class RateLimiter:
    """Allow `limit` attempts per `window` seconds per key (in memory)."""

    def __init__(self, limit: int, window: int):
        self.limit, self.window = limit, window
        self.hits: dict[str, deque] = defaultdict(deque)

    def allow(self, key: str) -> bool:
        t = time.monotonic()
        q = self.hits[key]
        while q and t - q[0] > self.window:
            q.popleft()
        if len(q) >= self.limit:
            return False
        q.append(t)
        return True
