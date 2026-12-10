"""
WebSocket hub: online status, ringing, and relaying a call between two users.

Client → server messages (JSON, field "type"):
  call      {to}                       start ringing a contact
  accept    {callId}                   callee picks up
  decline   {callId}                   callee rejects
  cancel    {callId}                   caller gives up before answer
  hangup    {callId}                   either side ends an answered call
  say       {callId, id, text, lang}   a recognised sentence (stored + forwarded)
  heard     {callId, id, text}         receiver's translation (stored + forwarded)
  speaking  {callId, on}               "is talking…" indicator
  interim   {callId, text}             live words while talking (not stored)
  want_audio {callId, on}              ask the other side to send their real voice
  cam       {callId, on}               camera on/off
  signal    {callId, data}             WebRTC offer/answer/ICE for video
  ping
"""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field

from aiohttp import WSMsgType, web

from . import auth
from .db import Database, now

log = logging.getLogger("voxt.realtime")

RING_TIMEOUT = 35  # seconds before an unanswered call becomes "missed"
MAX_TEXT = 2000


@dataclass
class ActiveCall:
    id: int
    caller_id: int
    callee_id: int
    caller_ws: web.WebSocketResponse
    callee_ws: web.WebSocketResponse | None = None
    answered: bool = False
    ring_task: asyncio.Task | None = field(default=None, repr=False)

    def other_ws(self, ws):
        return self.callee_ws if ws is self.caller_ws else self.caller_ws

    def has(self, ws):
        return ws is self.caller_ws or ws is self.callee_ws


class Hub:
    def __init__(self, db: Database):
        self.db = db
        self.sockets: dict[int, set[web.WebSocketResponse]] = {}
        self.calls: dict[int, ActiveCall] = {}
        self.user_call: dict[int, int] = {}  # user_id -> active call id

    # ---------- presence ----------

    def is_online(self, user_id: int) -> bool:
        return bool(self.sockets.get(user_id))

    def is_busy(self, user_id: int) -> bool:
        return user_id in self.user_call

    async def send(self, ws, msg: dict):
        if ws is not None and not ws.closed:
            try:
                await ws.send_str(json.dumps(msg))
            except Exception:  # socket closing
                pass

    async def send_user(self, user_id: int, msg: dict, except_ws=None):
        for ws in list(self.sockets.get(user_id, ())):
            if ws is not except_ws:
                await self.send(ws, msg)

    async def broadcast_presence(self, user_id: int):
        watchers = self.db.all("SELECT owner_id FROM contacts WHERE contact_id = ?", (user_id,))
        msg = {"type": "presence", "userId": user_id, "online": self.is_online(user_id), "busy": self.is_busy(user_id)}
        for w in watchers:
            await self.send_user(w["owner_id"], msg)

    async def profile_changed(self, user: dict):
        watchers = self.db.all("SELECT owner_id FROM contacts WHERE contact_id = ?", (user["id"],))
        msg = {"type": "contact_updated", "user": auth.public_user(user)}
        for w in watchers:
            await self.send_user(w["owner_id"], msg)
        await self.send_user(user["id"], {"type": "me_updated", "user": auth.private_user(user)})

    async def end_calls_between(self, a: int, b: int):
        for call in list(self.calls.values()):
            if {call.caller_id, call.callee_id} == {a, b}:
                await self.finish(call, "ended" if call.answered else "cancelled", reason="blocked")

    async def disconnect_user(self, user_id: int):
        for ws in list(self.sockets.get(user_id, ())):
            await ws.close()

    # ---------- connection ----------

    async def handle(self, request: web.Request):
        # Only accept sockets opened by our own pages.
        origin = request.headers.get("Origin")
        hosts = {request.host, request.headers.get("X-Forwarded-Host", "").split(",")[0].strip()}
        if origin and origin.split("://", 1)[-1] not in hosts:
            raise web.HTTPForbidden(text="Bad origin")
        user = auth.user_from_request(request)
        if not user:
            raise web.HTTPUnauthorized(text="Please log in")

        ws = web.WebSocketResponse(heartbeat=25, max_msg_size=256 * 1024)
        await ws.prepare(request)
        uid = user["id"]
        was_online = self.is_online(uid)
        self.sockets.setdefault(uid, set()).add(ws)
        if not was_online:
            await self.broadcast_presence(uid)
        await self.send(ws, {"type": "hello", "user": auth.private_user(user)})

        try:
            async for raw in ws:
                if raw.type != WSMsgType.TEXT:
                    continue
                try:
                    msg = json.loads(raw.data)
                    if isinstance(msg, dict):
                        await self.dispatch(uid, ws, msg)
                except Exception:
                    log.exception("Bad message from user %s", uid)
        finally:
            await self.socket_closed(uid, ws)
        return ws

    async def socket_closed(self, uid: int, ws):
        socks = self.sockets.get(uid, set())
        socks.discard(ws)
        if not socks:
            self.sockets.pop(uid, None)
        # End a call that was bound to this socket.
        for call in list(self.calls.values()):
            if call.has(ws):
                if call.answered:
                    await self.finish(call, "ended", reason="disconnected", by=uid)
                elif ws is call.caller_ws:
                    await self.finish(call, "cancelled", reason="disconnected", by=uid)
            elif call.callee_id == uid and not call.answered and not self.is_online(uid):
                await self.finish(call, "missed", reason="offline", by=uid)
        if not self.is_online(uid):
            await self.broadcast_presence(uid)

    # ---------- call flow ----------

    def get_call(self, uid: int, msg: dict) -> ActiveCall | None:
        try:
            call = self.calls.get(int(msg.get("callId")))
        except (TypeError, ValueError):
            return None
        if call and uid in (call.caller_id, call.callee_id):
            return call
        return None

    async def dispatch(self, uid: int, ws, msg: dict):
        t = msg.get("type")
        if t == "ping":
            await self.send(ws, {"type": "pong"})
        elif t == "call":
            await self.start_call(uid, ws, msg)
        elif t in ("accept", "decline", "cancel", "hangup"):
            call = self.get_call(uid, msg)
            if not call:
                await self.send(ws, {"type": "call_gone", "callId": msg.get("callId")})
                return
            if t == "accept" and uid == call.callee_id and not call.answered:
                await self.accept(call, ws)
            elif t == "decline" and uid == call.callee_id and not call.answered:
                await self.finish(call, "declined", by=uid)
            elif t == "cancel" and uid == call.caller_id and not call.answered:
                await self.finish(call, "cancelled", by=uid)
            elif t == "hangup" and call.answered and call.has(ws):
                await self.finish(call, "ended", by=uid)
        elif t in ("say", "heard", "speaking", "interim", "cam", "want_audio", "signal"):
            call = self.get_call(uid, msg)
            if call and call.answered and call.has(ws):
                await self.relay(call, uid, ws, msg)

    async def start_call(self, uid: int, ws, msg: dict):
        try:
            to = int(msg.get("to"))
        except (TypeError, ValueError):
            return
        caller = self.db.one("SELECT * FROM users WHERE id = ?", (uid,))
        callee = self.db.one("SELECT * FROM users WHERE id = ?", (to,))
        if not callee or to == uid:
            await self.send(ws, {"type": "call_failed", "reason": "not_found"})
            return
        # Only mutual contacts may call each other (and never across a block).
        allowed = self.db.one("SELECT 1 AS x FROM contacts WHERE owner_id = ? AND contact_id = ?", (uid, to))
        blocked = self.db.one(
            "SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)",
            (uid, to, to, uid))
        if not allowed or blocked:
            await self.send(ws, {"type": "call_failed", "reason": "not_contact"})
            return
        if self.is_busy(uid):
            await self.send(ws, {"type": "call_failed", "reason": "you_busy"})
            return
        status = None
        if not self.is_online(to):
            status, reason = "missed", "offline"
        elif self.is_busy(to):
            status, reason = "missed", "busy"
        call_id, _ = self.db.run(
            "INSERT INTO calls (caller_id, callee_id, caller_lang, callee_lang, status, started_at, ended_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (uid, to, caller["lang"], callee["lang"], status or "ringing", now(), now() if status else None))
        if status:
            await self.send(ws, {"type": "call_failed", "reason": reason, "callId": call_id,
                                 "user": auth.public_user(callee)})
            await self.send_user(to, {"type": "missed_call", "from": auth.public_user(caller)})
            return

        call = ActiveCall(id=call_id, caller_id=uid, callee_id=to, caller_ws=ws)
        self.calls[call_id] = call
        self.user_call[uid] = call_id
        self.user_call[to] = call_id
        call.ring_task = asyncio.create_task(self.ring_timeout(call))
        await self.send(ws, {"type": "ringing", "callId": call_id, "user": auth.public_user(callee)})
        await self.send_user(to, {"type": "incoming", "callId": call_id, "from": auth.public_user(caller)})
        await self.broadcast_presence(uid)
        await self.broadcast_presence(to)

    async def ring_timeout(self, call: ActiveCall):
        await asyncio.sleep(RING_TIMEOUT)
        if call.id in self.calls and not call.answered:
            await self.finish(call, "missed", reason="no_answer")

    async def accept(self, call: ActiveCall, ws):
        call.answered = True
        call.callee_ws = ws
        if call.ring_task:
            call.ring_task.cancel()
        self.db.run("UPDATE calls SET status = 'answered', answered_at = ? WHERE id = ?", (now(), call.id))
        caller = self.db.one("SELECT * FROM users WHERE id = ?", (call.caller_id,))
        callee = self.db.one("SELECT * FROM users WHERE id = ?", (call.callee_id,))
        await self.send(call.caller_ws, {"type": "accepted", "callId": call.id, "user": auth.public_user(callee), "role": "caller"})
        await self.send(ws, {"type": "accepted", "callId": call.id, "user": auth.public_user(caller), "role": "callee"})
        # Stop ringing on the callee's other tabs/devices.
        await self.send_user(call.callee_id, {"type": "call_taken", "callId": call.id}, except_ws=ws)

    async def finish(self, call: ActiveCall, status: str, reason: str = "", by: int | None = None):
        if self.calls.pop(call.id, None) is None:
            return
        if call.ring_task:
            call.ring_task.cancel()
        for u in (call.caller_id, call.callee_id):
            if self.user_call.get(u) == call.id:
                self.user_call.pop(u, None)
        self.db.run("UPDATE calls SET status = ?, ended_at = ? WHERE id = ?", (status, now(), call.id))
        msg = {"type": "call_ended", "callId": call.id, "status": status, "reason": reason, "by": by}
        await self.send_user(call.caller_id, msg)
        await self.send_user(call.callee_id, msg)
        if status == "missed" and reason == "no_answer":
            caller = self.db.one("SELECT * FROM users WHERE id = ?", (call.caller_id,))
            if caller:
                await self.send_user(call.callee_id, {"type": "missed_call", "from": auth.public_user(caller)})
        await self.broadcast_presence(call.caller_id)
        await self.broadcast_presence(call.callee_id)

    async def relay(self, call: ActiveCall, uid: int, ws, msg: dict):
        t = msg["type"]
        out = {"type": t, "callId": call.id}
        if t == "say":
            text = str(msg.get("text", "")).strip()[:MAX_TEXT]
            client_id = str(msg.get("id", ""))[:64]
            if not text:
                return
            lang = str(msg.get("lang", ""))[:10]
            self.db.run(
                "INSERT INTO call_messages (call_id, sender_id, client_id, text, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                (call.id, uid, client_id, text, lang, now()))
            out.update(id=client_id, text=text, lang=lang)
        elif t == "heard":
            text = str(msg.get("text", "")).strip()[:MAX_TEXT]
            client_id = str(msg.get("id", ""))[:64]
            other_id = call.callee_id if uid == call.caller_id else call.caller_id
            self.db.run(
                "UPDATE call_messages SET translated = ? WHERE call_id = ? AND client_id = ? AND sender_id = ?",
                (text, call.id, client_id, other_id))
            out.update(id=client_id, text=text)
        elif t in ("speaking", "cam", "want_audio"):
            out["on"] = bool(msg.get("on"))
        elif t == "interim":
            out["text"] = str(msg.get("text", ""))[:300]  # live, not stored
        elif t == "signal":
            out["data"] = msg.get("data")
        await self.send(call.other_ws(ws), out)
