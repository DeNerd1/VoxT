"""REST API: accounts, profile, contacts, call history."""
from __future__ import annotations

from aiohttp import web

from . import auth
from .db import Database, now

routes = web.RouteTableDef()

LANG_CODES = {
    "en-US", "fr-FR", "es-ES", "de-DE", "it-IT", "sv-SE", "pt-PT", "nl-NL",
    "ja-JP", "ko-KR", "zh-CN", "ar-SA", "hi-IN", "pl-PL", "tr-TR",
}

login_limiter = auth.RateLimiter(limit=10, window=300)
signup_limiter = auth.RateLimiter(limit=5, window=3600)


def err(status: int, message: str) -> web.Response:
    return web.json_response({"error": message}, status=status)


async def read_json(request: web.Request) -> dict:
    # Requiring a JSON body also blocks cross-site form posts (CSRF).
    if request.content_type != "application/json":
        raise web.HTTPUnsupportedMediaType(text='{"error":"Expected JSON"}', content_type="application/json")
    try:
        data = await request.json()
    except Exception:
        raise web.HTTPBadRequest(text='{"error":"Invalid JSON"}', content_type="application/json")
    if not isinstance(data, dict):
        raise web.HTTPBadRequest(text='{"error":"Invalid JSON"}', content_type="application/json")
    return data


def require_user(request: web.Request) -> dict:
    user = auth.user_from_request(request)
    if not user:
        raise web.HTTPUnauthorized(text='{"error":"Please log in"}', content_type="application/json")
    return user


def client_ip(request: web.Request) -> str:
    return request.remote or "?"


def clean_display_name(value, fallback: str) -> str:
    name = " ".join(str(value or "").split())[:40]
    return name or fallback


# ---------- auth ----------

@routes.post("/api/auth/signup")
async def signup(request: web.Request):
    data = await read_json(request)
    if not signup_limiter.allow(client_ip(request)):
        return err(429, "Too many sign-ups from this network. Try again later.")
    username = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    lang = data.get("lang") if data.get("lang") in LANG_CODES else "en-US"
    if not auth.USERNAME_RE.match(username):
        return err(400, "Username must be 3–20 letters, numbers or _")
    if len(password) < 8:
        return err(400, "Password must be at least 8 characters")
    db: Database = request.app["db"]
    if db.one("SELECT id FROM users WHERE username = ?", (username,)):
        return err(409, "That username is taken")
    pw_hash, salt = auth.hash_password(password)
    user_id, _ = db.run(
        "INSERT INTO users (username, display_name, password_hash, password_salt, lang, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (username, clean_display_name(data.get("displayName"), username), pw_hash, salt, lang, now()))
    token = auth.create_session(db, user_id)
    user = db.one("SELECT * FROM users WHERE id = ?", (user_id,))
    resp = web.json_response({"user": auth.private_user(user)}, status=201)
    auth.set_session_cookie(request, resp, token)
    return resp


@routes.post("/api/auth/login")
async def login(request: web.Request):
    data = await read_json(request)
    if not login_limiter.allow(client_ip(request)):
        return err(429, "Too many login attempts. Wait a few minutes and try again.")
    db: Database = request.app["db"]
    user = db.one("SELECT * FROM users WHERE username = ?", (str(data.get("username", "")).strip(),))
    if not user or not auth.verify_password(str(data.get("password", "")), user["password_hash"], user["password_salt"]):
        return err(401, "Wrong username or password")
    token = auth.create_session(db, user["id"])
    resp = web.json_response({"user": auth.private_user(user)})
    auth.set_session_cookie(request, resp, token)
    return resp


@routes.post("/api/auth/logout")
async def logout(request: web.Request):
    token = request.cookies.get(auth.SESSION_COOKIE)
    if token:
        request.app["db"].run("DELETE FROM sessions WHERE token = ?", (token,))
    resp = web.json_response({"ok": True})
    resp.del_cookie(auth.SESSION_COOKIE, path="/")
    return resp


# ---------- profile ----------

@routes.get("/api/me")
async def me(request: web.Request):
    user = auth.user_from_request(request)
    return web.json_response({"user": auth.private_user(user) if user else None})


@routes.patch("/api/me")
async def update_me(request: web.Request):
    user = require_user(request)
    data = await read_json(request)
    fields = {}
    if "displayName" in data:
        fields["display_name"] = clean_display_name(data["displayName"], user["username"])
    if "lang" in data:
        if data["lang"] not in LANG_CODES:
            return err(400, "Unknown language")
        fields["lang"] = data["lang"]
    if "speechRate" in data:
        try:
            fields["speech_rate"] = min(2.0, max(0.5, float(data["speechRate"])))
        except (TypeError, ValueError):
            return err(400, "Invalid voice speed")
    if "allowRequests" in data:
        fields["allow_requests"] = 1 if data["allowRequests"] else 0
    if "geminiKey" in data:
        fields["gemini_key"] = str(data["geminiKey"] or "").strip()[:200]
    if fields:
        sets = ", ".join(f"{k} = ?" for k in fields)
        request.app["db"].run(f"UPDATE users SET {sets} WHERE id = ?", (*fields.values(), user["id"]))
    updated = request.app["db"].one("SELECT * FROM users WHERE id = ?", (user["id"],))
    await request.app["hub"].profile_changed(updated)
    return web.json_response({"user": auth.private_user(updated)})


@routes.post("/api/me/password")
async def change_password(request: web.Request):
    user = require_user(request)
    data = await read_json(request)
    if not auth.verify_password(str(data.get("current", "")), user["password_hash"], user["password_salt"]):
        return err(400, "Current password is wrong")
    new = str(data.get("new", ""))
    if len(new) < 8:
        return err(400, "New password must be at least 8 characters")
    pw_hash, salt = auth.hash_password(new)
    db: Database = request.app["db"]
    db.run("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?", (pw_hash, salt, user["id"]))
    # Log out every other device.
    db.run("DELETE FROM sessions WHERE user_id = ? AND token != ?",
           (user["id"], request.cookies.get(auth.SESSION_COOKIE, "")))
    return web.json_response({"ok": True})


@routes.delete("/api/me")
async def delete_me(request: web.Request):
    user = require_user(request)
    data = await read_json(request)
    if not auth.verify_password(str(data.get("password", "")), user["password_hash"], user["password_salt"]):
        return err(400, "Password is wrong")
    await request.app["hub"].disconnect_user(user["id"])
    request.app["db"].run("DELETE FROM users WHERE id = ?", (user["id"],))
    resp = web.json_response({"ok": True})
    resp.del_cookie(auth.SESSION_COOKIE, path="/")
    return resp


# ---------- call history ----------

def call_summary(row: dict, me_id: int) -> dict:
    outgoing = row["caller_id"] == me_id
    duration = 0
    if row["answered_at"] and row["ended_at"]:
        duration = max(0, row["ended_at"] - row["answered_at"])
    return {
        "id": row["id"],
        "direction": "outgoing" if outgoing else "incoming",
        "status": row["status"],
        "startedAt": row["started_at"],
        "answeredAt": row["answered_at"],
        "endedAt": row["ended_at"],
        "duration": duration,
        "myLang": row["caller_lang"] if outgoing else row["callee_lang"],
        "otherLang": row["callee_lang"] if outgoing else row["caller_lang"],
        "other": {
            "id": row["other_id"],
            "username": row["other_username"],
            "displayName": row["other_display_name"],
        },
        "messageCount": row.get("message_count", 0),
    }


CALL_SELECT = """
SELECT c.*, o.id AS other_id, o.username AS other_username, o.display_name AS other_display_name,
       (SELECT COUNT(*) FROM call_messages m WHERE m.call_id = c.id) AS message_count
FROM calls c
JOIN users o ON o.id = CASE WHEN c.caller_id = ? THEN c.callee_id ELSE c.caller_id END
"""


@routes.get("/api/calls")
async def call_history(request: web.Request):
    user = require_user(request)
    try:
        limit = min(200, max(1, int(request.query.get("limit", 50))))
    except ValueError:
        limit = 50
    rows = request.app["db"].all(
        CALL_SELECT + " WHERE (c.caller_id = ? OR c.callee_id = ?) AND c.status NOT IN ('ringing', 'answered') "
        "ORDER BY c.started_at DESC, c.id DESC LIMIT ?",
        (user["id"], user["id"], user["id"], limit))
    return web.json_response({"calls": [call_summary(r, user["id"]) for r in rows]})


@routes.get("/api/calls/{call_id:\\d+}")
async def call_detail(request: web.Request):
    user = require_user(request)
    db: Database = request.app["db"]
    row = db.one(CALL_SELECT + " WHERE c.id = ? AND (c.caller_id = ? OR c.callee_id = ?)",
                 (user["id"], int(request.match_info["call_id"]), user["id"], user["id"]))
    if not row:
        return err(404, "Call not found")
    msgs = db.all("SELECT * FROM call_messages WHERE call_id = ? ORDER BY id", (row["id"],))
    return web.json_response({
        "call": call_summary(row, user["id"]),
        "messages": [{
            "mine": m["sender_id"] == user["id"],
            "text": m["text"],
            "lang": m["lang"],
            "translated": m["translated"],
            "at": m["created_at"],
        } for m in msgs],
    })
