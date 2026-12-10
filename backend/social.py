"""
Who can reach whom.

- Contacts are mutual. Only mutual contacts can see each other's online status or call.
- You connect by (a) an invite link/code you send someone, or (b) a contact request
  by exact username, which the other person must accept (they can turn requests off).
- There is no user search, so nobody can browse who uses the app.
- Blocking removes the contact and stops requests and calls from that person.
"""
from __future__ import annotations

import secrets

from aiohttp import web

from . import auth
from .api import err, read_json, require_user
from .db import Database, now

routes = web.RouteTableDef()

INVITE_DAYS = 7
INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # no 0/O/1/I mix-ups
MAX_ACTIVE_INVITES = 20

request_limiter = auth.RateLimiter(limit=20, window=3600)
redeem_limiter = auth.RateLimiter(limit=15, window=600)

GENERIC_REQUEST_REPLY = "Request sent. If that username exists and accepts requests, they'll see it."


# ---------- helpers ----------

def are_contacts(db: Database, a: int, b: int) -> bool:
    return db.one("SELECT 1 AS x FROM contacts WHERE owner_id = ? AND contact_id = ?", (a, b)) is not None


def is_blocked_either_way(db: Database, a: int, b: int) -> bool:
    return db.one(
        "SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)",
        (a, b, b, a)) is not None


def connect(db: Database, a: int, b: int) -> None:
    t = now()
    db.run("INSERT OR IGNORE INTO contacts (owner_id, contact_id, created_at) VALUES (?, ?, ?)", (a, b, t))
    db.run("INSERT OR IGNORE INTO contacts (owner_id, contact_id, created_at) VALUES (?, ?, ?)", (b, a, t))
    db.run("DELETE FROM contact_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)", (a, b, b, a))


def disconnect(db: Database, a: int, b: int) -> None:
    db.run("DELETE FROM contacts WHERE (owner_id = ? AND contact_id = ?) OR (owner_id = ? AND contact_id = ?)", (a, b, b, a))


def normalize_code(raw) -> str:
    return "".join(ch for ch in str(raw or "").upper() if ch in INVITE_ALPHABET)[:8]


def format_code(code: str) -> str:
    return f"{code[:4]}-{code[4:]}"


def contact_list(request: web.Request, user_id: int) -> list[dict]:
    hub = request.app["hub"]
    rows = request.app["db"].all(
        "SELECT u.* FROM contacts c JOIN users u ON u.id = c.contact_id WHERE c.owner_id = ? "
        "ORDER BY u.display_name COLLATE NOCASE", (user_id,))
    return [{**auth.public_user(r), "online": hub.is_online(r["id"]), "busy": hub.is_busy(r["id"])} for r in rows]


def request_lists(db: Database, user_id: int) -> dict:
    incoming = db.all(
        "SELECT r.id AS req_id, r.created_at AS req_at, r.from_id, u.username, u.display_name, u.lang "
        "FROM contact_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? AND r.hidden = 0 "
        "ORDER BY r.created_at DESC",
        (user_id,))
    outgoing = db.all(
        "SELECT r.id AS req_id, r.created_at AS req_at, r.to_username AS username "
        "FROM contact_requests r WHERE r.from_id = ? ORDER BY r.created_at DESC",
        (user_id,))
    return {
        "incoming": [{"id": r["req_id"], "createdAt": r["req_at"], "from": {
            "id": r["from_id"], "username": r["username"], "displayName": r["display_name"], "lang": r["lang"]}}
            for r in incoming],
        # Only the username you typed; nothing more about them until they accept.
        "outgoing": [{"id": r["req_id"], "createdAt": r["req_at"], "username": r["username"]} for r in outgoing],
    }


async def notify(request: web.Request, user_id: int, msg: dict) -> None:
    await request.app["hub"].send_user(user_id, msg)


async def contacts_changed(request: web.Request, *user_ids: int) -> None:
    hub = request.app["hub"]
    for uid in user_ids:
        await hub.send_user(uid, {"type": "contacts_changed"})
        await hub.broadcast_presence(uid)


def snapshot(request: web.Request, user_id: int) -> dict:
    db: Database = request.app["db"]
    return {"contacts": contact_list(request, user_id), "requests": request_lists(db, user_id)}


# ---------- contacts ----------

@routes.get("/api/contacts")
async def get_contacts(request: web.Request):
    user = require_user(request)
    return web.json_response(snapshot(request, user["id"]))


@routes.delete("/api/contacts/{contact_id:\\d+}")
async def remove_contact(request: web.Request):
    user = require_user(request)
    other = int(request.match_info["contact_id"])
    disconnect(request.app["db"], user["id"], other)
    await contacts_changed(request, user["id"], other)
    return web.json_response(snapshot(request, user["id"]))


# ---------- contact requests ----------

@routes.post("/api/requests")
async def send_request(request: web.Request):
    user = require_user(request)
    data = await read_json(request)
    if not request_limiter.allow(f"u{user['id']}"):
        return err(429, "You've sent a lot of requests. Try again later.")
    db: Database = request.app["db"]
    username = str(data.get("username", "")).strip().lstrip("@")
    if not username:
        return err(400, "Type a username")
    other = db.one("SELECT * FROM users WHERE username = ?", (username,))
    if other and other["id"] == user["id"]:
        return err(400, "That's your own username")
    if other and are_contacts(db, user["id"], other["id"]):
        return err(409, "You're already contacts")

    # From here on the sender always sees the same thing ("pending"), so nobody can test
    # which usernames exist, who has requests switched off, or who blocked them.
    reply_status = 202
    message = GENERIC_REQUEST_REPLY
    if not other:
        db.run("INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, hidden, created_at) "
               "VALUES (?, NULL, ?, 1, ?)", (user["id"], username, now()))
    elif is_blocked_either_way(db, user["id"], other["id"]) or not other["allow_requests"]:
        db.run("INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, hidden, created_at) "
               "VALUES (?, ?, ?, 1, ?)", (user["id"], other["id"], other["username"], now()))
    elif db.one("SELECT id FROM contact_requests WHERE from_id = ? AND to_id = ?", (other["id"], user["id"])):
        # They already asked you: that's a match.
        connect(db, user["id"], other["id"])
        await notify(request, other["id"], {"type": "request_accepted", "user": auth.public_user(user)})
        await contacts_changed(request, user["id"], other["id"])
        reply_status, message = 201, f"You and {other['display_name']} are now contacts."
    else:
        _, added = db.run("INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, created_at) "
                          "VALUES (?, ?, ?, ?)", (user["id"], other["id"], other["username"], now()))
        if added:
            await notify(request, other["id"], {"type": "request_received", "from": auth.public_user(user)})
    return web.json_response({"message": message, **snapshot(request, user["id"])}, status=reply_status)


def get_request(db: Database, req_id: int) -> dict | None:
    return db.one("SELECT * FROM contact_requests WHERE id = ?", (req_id,))


@routes.post("/api/requests/{req_id:\\d+}/accept")
async def accept_request(request: web.Request):
    user = require_user(request)
    db: Database = request.app["db"]
    req = get_request(db, int(request.match_info["req_id"]))
    if not req or req["to_id"] != user["id"] or req["hidden"]:
        return err(404, "Request not found")
    connect(db, req["from_id"], user["id"])
    await notify(request, req["from_id"], {"type": "request_accepted", "user": auth.public_user(user)})
    await contacts_changed(request, user["id"], req["from_id"])
    return web.json_response(snapshot(request, user["id"]))


@routes.post("/api/requests/{req_id:\\d+}/decline")
async def decline_request(request: web.Request):
    user = require_user(request)
    db: Database = request.app["db"]
    req = get_request(db, int(request.match_info["req_id"]))
    if not req or req["to_id"] != user["id"] or req["hidden"]:
        return err(404, "Request not found")
    # The sender is not told: on their side it simply stays "pending" until they cancel it.
    db.run("UPDATE contact_requests SET hidden = 1 WHERE id = ?", (req["id"],))
    return web.json_response(snapshot(request, user["id"]))


@routes.delete("/api/requests/{req_id:\\d+}")
async def cancel_request(request: web.Request):
    user = require_user(request)
    db: Database = request.app["db"]
    req = get_request(db, int(request.match_info["req_id"]))
    if not req or req["from_id"] != user["id"]:
        return err(404, "Request not found")
    db.run("DELETE FROM contact_requests WHERE id = ?", (req["id"],))
    if req["to_id"] and not req["hidden"]:
        await notify(request, req["to_id"], {"type": "contacts_changed"})
    return web.json_response(snapshot(request, user["id"]))


# ---------- invites ----------

def invite_json(row: dict) -> dict:
    return {"code": format_code(row["code"]), "createdAt": row["created_at"], "expiresAt": row["expires_at"]}


def active_invites(db: Database, user_id: int) -> list[dict]:
    rows = db.all(
        "SELECT * FROM invites WHERE owner_id = ? AND used_by IS NULL AND revoked = 0 AND expires_at > ? "
        "ORDER BY created_at DESC", (user_id, now()))
    return [invite_json(r) for r in rows]


@routes.get("/api/invites")
async def list_invites(request: web.Request):
    user = require_user(request)
    return web.json_response({"invites": active_invites(request.app["db"], user["id"])})


@routes.post("/api/invites")
async def create_invite(request: web.Request):
    user = require_user(request)
    db: Database = request.app["db"]
    if len(active_invites(db, user["id"])) >= MAX_ACTIVE_INVITES:
        return err(429, f"You have {MAX_ACTIVE_INVITES} unused invites. Cancel some first.")
    for _ in range(5):
        code = "".join(secrets.choice(INVITE_ALPHABET) for _ in range(8))
        if not db.one("SELECT code FROM invites WHERE code = ?", (code,)):
            break
    row = {"code": code, "created_at": now(), "expires_at": now() + INVITE_DAYS * 86400}
    db.run("INSERT INTO invites (code, owner_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
           (code, user["id"], row["created_at"], row["expires_at"]))
    return web.json_response({"invite": invite_json(row), "invites": active_invites(db, user["id"])}, status=201)


@routes.delete("/api/invites/{code}")
async def revoke_invite(request: web.Request):
    user = require_user(request)
    db: Database = request.app["db"]
    db.run("UPDATE invites SET revoked = 1 WHERE code = ? AND owner_id = ?",
           (normalize_code(request.match_info["code"]), user["id"]))
    return web.json_response({"invites": active_invites(db, user["id"])})


def usable_invite(db: Database, code: str) -> dict | None:
    if len(code) != 8:
        return None
    return db.one(
        "SELECT i.*, u.display_name, u.username, u.lang FROM invites i JOIN users u ON u.id = i.owner_id "
        "WHERE i.code = ? AND i.used_by IS NULL AND i.revoked = 0 AND i.expires_at > ?", (code, now()))


@routes.get("/api/invites/{code}/preview")
async def preview_invite(request: web.Request):
    """Who sent this invite. Works logged out, so the landing page can say 'Anna invited you'."""
    if not redeem_limiter.allow(f"ip{request.remote}"):
        return err(429, "Too many attempts. Wait a few minutes.")
    inv = usable_invite(request.app["db"], normalize_code(request.match_info["code"]))
    if not inv:
        return err(404, "This invite is not valid. It may have expired, been used already, or been cancelled.")
    return web.json_response({"from": {"displayName": inv["display_name"], "username": inv["username"], "lang": inv["lang"]},
                              "expiresAt": inv["expires_at"]})


@routes.post("/api/invites/{code}/accept")
async def accept_invite(request: web.Request):
    user = require_user(request)
    if not redeem_limiter.allow(f"u{user['id']}"):
        return err(429, "Too many attempts. Wait a few minutes.")
    db: Database = request.app["db"]
    inv = usable_invite(db, normalize_code(request.match_info["code"]))
    if not inv:
        return err(404, "This invite is not valid. It may have expired, been used already, or been cancelled.")
    owner_id = inv["owner_id"]
    if owner_id == user["id"]:
        return err(400, "This is your own invite. Send it to the person you want to talk to.")
    if is_blocked_either_way(db, owner_id, user["id"]):
        return err(404, "This invite is not valid.")
    # Mark used first so the same code can't be redeemed twice.
    _, changed = db.run("UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL",
                        (user["id"], now(), inv["code"]))
    if not changed:
        return err(404, "This invite was just used by someone else.")
    connect(db, owner_id, user["id"])
    owner = db.one("SELECT * FROM users WHERE id = ?", (owner_id,))
    await notify(request, owner_id, {"type": "invite_accepted", "user": auth.public_user(user)})
    await contacts_changed(request, owner_id, user["id"])
    return web.json_response({"contact": auth.public_user(owner), **snapshot(request, user["id"])})


# ---------- blocking ----------

@routes.get("/api/blocks")
async def list_blocks(request: web.Request):
    user = require_user(request)
    rows = request.app["db"].all(
        "SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC",
        (user["id"],))
    return web.json_response({"blocked": [auth.public_user(r) for r in rows]})


@routes.post("/api/blocks")
async def block_user(request: web.Request):
    user = require_user(request)
    data = await read_json(request)
    db: Database = request.app["db"]
    try:
        other_id = int(data.get("userId"))
    except (TypeError, ValueError):
        return err(400, "Missing user")
    if other_id == user["id"] or not db.one("SELECT id FROM users WHERE id = ?", (other_id,)):
        return err(404, "User not found")
    db.run("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)",
           (user["id"], other_id, now()))
    disconnect(db, user["id"], other_id)
    db.run("DELETE FROM contact_requests WHERE from_id = ? AND to_id = ?", (user["id"], other_id))
    # Their request to me stays "pending" on their side, so they can't tell they were blocked.
    db.run("UPDATE contact_requests SET hidden = 1 WHERE from_id = ? AND to_id = ?", (other_id, user["id"]))
    await request.app["hub"].end_calls_between(user["id"], other_id)
    await contacts_changed(request, user["id"], other_id)
    return web.json_response(snapshot(request, user["id"]))


@routes.delete("/api/blocks/{user_id:\\d+}")
async def unblock_user(request: web.Request):
    user = require_user(request)
    request.app["db"].run("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?",
                          (user["id"], int(request.match_info["user_id"])))
    return await list_blocks(request)
