/**
 * The whole VoxTranslate server as one Durable Object: SQLite storage, REST API and
 * live WebSocket connections (online status, ringing, relaying calls). It is the Cloudflare
 * version of backend/ (Python) and speaks exactly the same API and WebSocket protocol,
 * so the pages in public/ work with either.
 *
 * WebSockets use the Hibernation API: the object can sleep between messages without
 * dropping connections, so live call state is kept in SQLite (active_calls) and in each
 * socket's attachment, not in memory. Ring timeouts use the object's alarm.
 */
import { DurableObject } from 'cloudflare:workers';
import { SCHEMA } from './schema.js';
import { routes as apiRoutes, publicUser, privateUser } from './api.js';
import { routes as socialRoutes } from './social.js';
import { userFromRequest } from './auth.js';
import { json, err, HttpError, now, randomToken, str } from './util.js';

const RING_TIMEOUT_MS = 35_000;
const MAX_TEXT = 2000;
const ROUTES = [...apiRoutes, ...socialRoutes];

export class VoxtApp extends DurableObject {
    constructor(ctx, env) {
        super(ctx, env);
        this.sql = ctx.storage.sql;
        ctx.blockConcurrencyWhile(async () => {
            this.sql.exec(SCHEMA);
            this.run('DELETE FROM sessions WHERE expires_at < ?', now());
            this.reconcileCalls();
        });
        // Keep-alive pings from the pages are answered without waking the object.
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
    }

    /* ---------- SQL helpers ---------- */

    all(query, ...args) {
        return this.sql.exec(query, ...args.map(a => (a === undefined ? null : a))).toArray();
    }

    one(query, ...args) {
        return this.all(query, ...args)[0] || null;
    }

    /** Runs a statement; returns the number of rows written. */
    run(query, ...args) {
        const cursor = this.sql.exec(query, ...args.map(a => (a === undefined ? null : a)));
        cursor.toArray();
        return cursor.rowsWritten;
    }

    transaction(fn) {
        return this.ctx.storage.transactionSync(fn);
    }

    /* ---------- HTTP ---------- */

    async fetch(request) {
        const url = new URL(request.url);
        try {
            if (url.pathname === '/ws') return this.handleWebSocket(request);
            if (url.pathname === '/healthz') {
                this.one('SELECT 1 AS ok');
                return json({ ok: true });
            }
            for (const [method, pattern, handler] of ROUTES) {
                const m = url.pathname.match(pattern);
                if (!m) continue;
                if (request.method !== method) continue;
                return await handler(this, request, m.groups || {});
            }
            const known = ROUTES.some(([, pattern]) => pattern.test(url.pathname));
            return err(known ? 405 : 404, known ? 'Method not allowed' : 'Not found');
        } catch (e) {
            if (e instanceof HttpError) return err(e.status, e.message);
            console.error('Request failed', url.pathname, e?.stack || e);
            return err(500, 'Server error');
        }
    }

    /* ---------- presence ---------- */

    sockets(userId, exceptSid = null) {
        return this.ctx.getWebSockets(String(userId)).filter(ws => {
            if (ws.readyState !== 1) return false; // OPEN
            const att = ws.deserializeAttachment();
            return att && att.sid !== exceptSid;
        });
    }

    socketBySid(userId, sid) {
        return this.sockets(userId).find(ws => ws.deserializeAttachment()?.sid === sid) || null;
    }

    isOnline(userId, exceptSid = null) {
        return this.sockets(userId, exceptSid).length > 0;
    }

    isBusy(userId) {
        return !!this.one('SELECT id FROM active_calls WHERE caller_id = ? OR callee_id = ?', userId, userId);
    }

    send(ws, msg) {
        if (!ws) return;
        try { ws.send(JSON.stringify(msg)); } catch { /* closing */ }
    }

    sendUser(userId, msg, exceptSid = null) {
        for (const ws of this.sockets(userId, exceptSid)) this.send(ws, msg);
    }

    broadcastPresence(userId, exceptSid = null) {
        const msg = { type: 'presence', userId, online: this.isOnline(userId, exceptSid), busy: this.isBusy(userId) };
        for (const w of this.all('SELECT owner_id FROM contacts WHERE contact_id = ?', userId)) this.sendUser(w.owner_id, msg);
    }

    profileChanged(user) {
        const msg = { type: 'contact_updated', user: publicUser(user) };
        for (const w of this.all('SELECT owner_id FROM contacts WHERE contact_id = ?', user.id)) this.sendUser(w.owner_id, msg);
        this.sendUser(user.id, { type: 'me_updated', user: privateUser(user) });
    }

    disconnectUser(userId) {
        for (const ws of this.ctx.getWebSockets(String(userId))) {
            try { ws.close(1000, 'Account deleted'); } catch { /* ignore */ }
        }
    }

    /* ---------- WebSocket lifecycle ---------- */

    handleWebSocket(request) {
        if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return err(426, 'Expected WebSocket');
        // Only accept sockets opened by our own pages.
        const origin = request.headers.get('Origin');
        if (origin && new URL(origin).host !== new URL(request.url).host) return new Response('Bad origin', { status: 403 });
        const user = userFromRequest(this, request);
        if (!user) return new Response('Please log in', { status: 401 });

        const wasOnline = this.isOnline(user.id);
        const { 0: client, 1: server } = new WebSocketPair();
        this.ctx.acceptWebSocket(server, [String(user.id)]);
        server.serializeAttachment({ uid: user.id, sid: randomToken(9) });
        this.send(server, { type: 'hello', user: privateUser(user) });
        if (!wasOnline) this.broadcastPresence(user.id);
        return new Response(null, { status: 101, webSocket: client });
    }

    async webSocketMessage(ws, raw) {
        if (typeof raw !== 'string') return;
        const att = ws.deserializeAttachment();
        if (!att) return;
        let msg;
        try { msg = JSON.parse(raw); } catch { return; }
        if (!msg || typeof msg !== 'object') return;
        try {
            this.dispatch(att.uid, att.sid, ws, msg);
        } catch (e) {
            console.error('Bad message from user', att.uid, e?.stack || e);
        }
    }

    async webSocketClose(ws, code) {
        this.socketClosed(ws);
        try { ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye'); } catch { /* already closed */ }
    }

    async webSocketError(ws) {
        this.socketClosed(ws);
    }

    socketClosed(ws) {
        const att = ws.deserializeAttachment();
        if (!att || att.closed) return;
        ws.serializeAttachment({ ...att, closed: true });
        const { uid, sid } = att;
        for (const call of this.all('SELECT * FROM active_calls WHERE caller_id = ? OR callee_id = ?', uid, uid)) {
            const bound = sid === call.caller_sid || sid === call.callee_sid;
            if (call.answered && bound) this.finish(call, 'ended', 'disconnected', uid);
            else if (!call.answered && sid === call.caller_sid) this.finish(call, 'cancelled', 'disconnected', uid);
            else if (!call.answered && call.callee_id === uid && !this.isOnline(uid, sid)) this.finish(call, 'missed', 'offline', uid);
        }
        if (!this.isOnline(uid, sid)) this.broadcastPresence(uid, sid);
    }

    /** After a restart or deploy, drop calls whose sockets are gone. */
    reconcileCalls() {
        for (const call of this.all('SELECT * FROM active_calls')) {
            const callerOk = !!this.socketBySid(call.caller_id, call.caller_sid);
            const calleeOk = !call.answered || !!this.socketBySid(call.callee_id, call.callee_sid);
            if (!callerOk || !calleeOk) this.finish(call, call.answered ? 'ended' : 'failed', 'restart');
        }
        this.scheduleAlarm();
    }

    /* ---------- call flow ---------- */

    getCall(uid, msg) {
        const id = Number.parseInt(msg.callId, 10);
        if (!Number.isFinite(id)) return null;
        const call = this.one('SELECT * FROM active_calls WHERE id = ?', id);
        return call && (call.caller_id === uid || call.callee_id === uid) ? call : null;
    }

    dispatch(uid, sid, ws, msg) {
        const t = msg.type;
        if (t === 'ping') return this.send(ws, { type: 'pong' });
        if (t === 'call') return this.startCall(uid, sid, ws, msg);
        if (['accept', 'decline', 'cancel', 'hangup'].includes(t)) {
            const call = this.getCall(uid, msg);
            if (!call) return this.send(ws, { type: 'call_gone', callId: msg.callId });
            const bound = sid === call.caller_sid || sid === call.callee_sid;
            if (t === 'accept' && uid === call.callee_id && !call.answered) return this.accept(call, sid, ws);
            if (t === 'decline' && uid === call.callee_id && !call.answered) return this.finish(call, 'declined', '', uid);
            if (t === 'cancel' && uid === call.caller_id && !call.answered) return this.finish(call, 'cancelled', '', uid);
            if (t === 'hangup' && call.answered && bound) return this.finish(call, 'ended', '', uid);
            return;
        }
        if (['say', 'heard', 'speaking', 'interim', 'cam', 'want_audio', 'signal'].includes(t)) {
            const call = this.getCall(uid, msg);
            if (call && call.answered && (sid === call.caller_sid || sid === call.callee_sid)) this.relay(call, uid, sid, msg);
        }
    }

    startCall(uid, sid, ws, msg) {
        const to = Number.parseInt(msg.to, 10);
        if (!Number.isFinite(to)) return;
        const caller = this.one('SELECT * FROM users WHERE id = ?', uid);
        const callee = this.one('SELECT * FROM users WHERE id = ?', to);
        if (!callee || to === uid) return this.send(ws, { type: 'call_failed', reason: 'not_found' });
        // Only mutual contacts may call each other (and never across a block).
        const allowed = this.one('SELECT 1 AS x FROM contacts WHERE owner_id = ? AND contact_id = ?', uid, to);
        const blocked = this.one(
            'SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', uid, to, to, uid);
        if (!allowed || blocked) return this.send(ws, { type: 'call_failed', reason: 'not_contact' });
        if (this.isBusy(uid)) return this.send(ws, { type: 'call_failed', reason: 'you_busy' });

        let status = null;
        let reason = '';
        if (!this.isOnline(to)) { status = 'missed'; reason = 'offline'; }
        else if (this.isBusy(to)) { status = 'missed'; reason = 'busy'; }
        const t = now();
        const row = this.one(
            'INSERT INTO calls (caller_id, callee_id, caller_lang, callee_lang, status, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
            uid, to, caller.lang, callee.lang, status || 'ringing', t, status ? t : null);
        if (status) {
            this.send(ws, { type: 'call_failed', reason, callId: row.id, user: publicUser(callee) });
            this.sendUser(to, { type: 'missed_call', from: publicUser(caller) });
            return;
        }
        this.run('INSERT INTO active_calls (id, caller_id, callee_id, caller_sid, ring_deadline) VALUES (?, ?, ?, ?, ?)',
            row.id, uid, to, sid, Date.now() + RING_TIMEOUT_MS);
        this.scheduleAlarm();
        this.send(ws, { type: 'ringing', callId: row.id, user: publicUser(callee) });
        this.sendUser(to, { type: 'incoming', callId: row.id, from: publicUser(caller) });
        this.broadcastPresence(uid);
        this.broadcastPresence(to);
    }

    accept(call, sid, ws) {
        this.run('UPDATE active_calls SET answered = 1, callee_sid = ? WHERE id = ?', sid, call.id);
        this.run("UPDATE calls SET status = 'answered', answered_at = ? WHERE id = ?", now(), call.id);
        this.scheduleAlarm();
        const caller = this.one('SELECT * FROM users WHERE id = ?', call.caller_id);
        const callee = this.one('SELECT * FROM users WHERE id = ?', call.callee_id);
        this.send(this.socketBySid(call.caller_id, call.caller_sid),
            { type: 'accepted', callId: call.id, user: publicUser(callee), role: 'caller' });
        this.send(ws, { type: 'accepted', callId: call.id, user: publicUser(caller), role: 'callee' });
        // Stop ringing on the callee's other tabs/devices.
        this.sendUser(call.callee_id, { type: 'call_taken', callId: call.id }, sid);
    }

    finish(call, status, reason = '', by = null) {
        const removed = this.run('DELETE FROM active_calls WHERE id = ?', call.id);
        if (!removed) return;
        this.run('UPDATE calls SET status = ?, ended_at = ? WHERE id = ?', status, now(), call.id);
        const msg = { type: 'call_ended', callId: call.id, status, reason, by };
        this.sendUser(call.caller_id, msg);
        this.sendUser(call.callee_id, msg);
        if (status === 'missed' && reason === 'no_answer') {
            const caller = this.one('SELECT * FROM users WHERE id = ?', call.caller_id);
            if (caller) this.sendUser(call.callee_id, { type: 'missed_call', from: publicUser(caller) });
        }
        this.broadcastPresence(call.caller_id);
        this.broadcastPresence(call.callee_id);
        this.scheduleAlarm();
    }

    endCallsBetween(a, b) {
        for (const call of this.all(
            'SELECT * FROM active_calls WHERE (caller_id = ? AND callee_id = ?) OR (caller_id = ? AND callee_id = ?)', a, b, b, a)) {
            this.finish(call, call.answered ? 'ended' : 'cancelled', 'blocked');
        }
    }

    relay(call, uid, sid, msg) {
        const t = msg.type;
        const out = { type: t, callId: call.id };
        const otherId = uid === call.caller_id ? call.callee_id : call.caller_id;
        if (t === 'say') {
            const text = str(msg.text).trim().slice(0, MAX_TEXT);
            const clientId = str(msg.id).slice(0, 64);
            if (!text) return;
            const lang = str(msg.lang).slice(0, 10);
            this.run('INSERT INTO call_messages (call_id, sender_id, client_id, text, lang, created_at) VALUES (?, ?, ?, ?, ?, ?)',
                call.id, uid, clientId, text, lang, now());
            Object.assign(out, { id: clientId, text, lang });
        } else if (t === 'heard') {
            const text = str(msg.text).trim().slice(0, MAX_TEXT);
            const clientId = str(msg.id).slice(0, 64);
            this.run('UPDATE call_messages SET translated = ? WHERE call_id = ? AND client_id = ? AND sender_id = ?',
                text, call.id, clientId, otherId);
            Object.assign(out, { id: clientId, text });
        } else if (t === 'speaking' || t === 'cam' || t === 'want_audio') {
            out.on = !!msg.on;
        } else if (t === 'interim') {
            out.text = str(msg.text).slice(0, 300); // live, not stored
        } else if (t === 'signal') {
            out.data = msg.data;
        }
        const otherSid = sid === call.caller_sid ? call.callee_sid : call.caller_sid;
        this.send(this.socketBySid(otherId, otherSid), out);
    }

    /* ---------- ring timeouts ---------- */

    scheduleAlarm() {
        const next = this.one('SELECT MIN(ring_deadline) AS t FROM active_calls WHERE answered = 0');
        if (next && next.t) this.ctx.storage.setAlarm(next.t);
        else this.ctx.storage.deleteAlarm();
    }

    async alarm() {
        for (const call of this.all('SELECT * FROM active_calls WHERE answered = 0 AND ring_deadline <= ?', Date.now() + 250)) {
            this.finish(call, 'missed', 'no_answer');
        }
        this.scheduleAlarm();
    }
}
