/**
 * Who can reach whom. Mirrors backend/social.py:
 * mutual contacts only; connect by one-time invite link/code or an accepted request;
 * no user search; senders always see "pending"; blocking.
 */
import { publicUser, RateLimiter } from './auth.js';
import { requireUser } from './api.js';
import { json, err, readJson, now, str, toInt } from './util.js';

const INVITE_DAYS = 7;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ACTIVE_INVITES = 20;
const GENERIC_REQUEST_REPLY = "Request sent. If that username exists and accepts requests, they'll see it.";

const requestLimiter = new RateLimiter(20, 3600);
const redeemLimiter = new RateLimiter(15, 600);

/* ---------- helpers ---------- */

export const areContacts = (app, a, b) => !!app.one('SELECT 1 AS x FROM contacts WHERE owner_id = ? AND contact_id = ?', a, b);

export const isBlockedEitherWay = (app, a, b) => !!app.one(
    'SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)', a, b, b, a);

function connect(app, a, b) {
    const t = now();
    app.run('INSERT OR IGNORE INTO contacts (owner_id, contact_id, created_at) VALUES (?, ?, ?)', a, b, t);
    app.run('INSERT OR IGNORE INTO contacts (owner_id, contact_id, created_at) VALUES (?, ?, ?)', b, a, t);
    app.run('DELETE FROM contact_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)', a, b, b, a);
}

const disconnect = (app, a, b) =>
    app.run('DELETE FROM contacts WHERE (owner_id = ? AND contact_id = ?) OR (owner_id = ? AND contact_id = ?)', a, b, b, a);

const normalizeCode = (raw) => [...str(raw).toUpperCase()].filter(ch => INVITE_ALPHABET.includes(ch)).join('').slice(0, 8);
const formatCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

function contactList(app, userId) {
    return app.all(
        'SELECT u.* FROM contacts c JOIN users u ON u.id = c.contact_id WHERE c.owner_id = ? ORDER BY u.display_name COLLATE NOCASE',
        userId,
    ).map(r => ({ ...publicUser(r), online: app.isOnline(r.id), busy: app.isBusy(r.id) }));
}

function requestLists(app, userId) {
    const incoming = app.all(
        `SELECT r.id AS req_id, r.created_at AS req_at, r.from_id, u.username, u.display_name, u.lang
         FROM contact_requests r JOIN users u ON u.id = r.from_id WHERE r.to_id = ? AND r.hidden = 0
         ORDER BY r.created_at DESC`, userId);
    const outgoing = app.all(
        `SELECT r.id AS req_id, r.created_at AS req_at, r.to_username AS username
         FROM contact_requests r WHERE r.from_id = ? ORDER BY r.created_at DESC`, userId);
    return {
        incoming: incoming.map(r => ({
            id: r.req_id, createdAt: r.req_at,
            from: { id: r.from_id, username: r.username, displayName: r.display_name, lang: r.lang },
        })),
        // Only the username you typed; nothing more until they accept.
        outgoing: outgoing.map(r => ({ id: r.req_id, createdAt: r.req_at, username: r.username })),
    };
}

const snapshot = (app, userId) => ({ contacts: contactList(app, userId), requests: requestLists(app, userId) });

function contactsChanged(app, ...userIds) {
    for (const uid of userIds) {
        app.sendUser(uid, { type: 'contacts_changed' });
        app.broadcastPresence(uid);
    }
}

/* ---------- contacts ---------- */

async function getContacts(app, request) {
    const user = requireUser(app, request);
    return json(snapshot(app, user.id));
}

async function removeContact(app, request, params) {
    const user = requireUser(app, request);
    const other = toInt(params.id);
    disconnect(app, user.id, other);
    contactsChanged(app, user.id, other);
    return json(snapshot(app, user.id));
}

/* ---------- requests ---------- */

async function sendRequest(app, request) {
    const user = requireUser(app, request);
    const data = await readJson(request);
    if (!requestLimiter.allow(`u${user.id}`)) return err(429, "You've sent a lot of requests. Try again later.");
    const username = str(data.username).trim().replace(/^@/, '');
    if (!username) return err(400, 'Type a username');
    const other = app.one('SELECT * FROM users WHERE username = ?', username);
    if (other && other.id === user.id) return err(400, "That's your own username");
    if (other && areContacts(app, user.id, other.id)) return err(409, "You're already contacts");

    // From here on the sender always sees the same thing ("pending").
    let status = 202;
    let message = GENERIC_REQUEST_REPLY;
    if (!other) {
        app.run('INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, hidden, created_at) VALUES (?, NULL, ?, 1, ?)',
            user.id, username, now());
    } else if (isBlockedEitherWay(app, user.id, other.id) || !other.allow_requests) {
        app.run('INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, hidden, created_at) VALUES (?, ?, ?, 1, ?)',
            user.id, other.id, other.username, now());
    } else if (app.one('SELECT id FROM contact_requests WHERE from_id = ? AND to_id = ?', other.id, user.id)) {
        connect(app, user.id, other.id);
        app.sendUser(other.id, { type: 'request_accepted', user: publicUser(user) });
        contactsChanged(app, user.id, other.id);
        status = 201;
        message = `You and ${other.display_name} are now contacts.`;
    } else {
        const added = app.run('INSERT OR IGNORE INTO contact_requests (from_id, to_id, to_username, created_at) VALUES (?, ?, ?, ?)',
            user.id, other.id, other.username, now());
        if (added) app.sendUser(other.id, { type: 'request_received', from: publicUser(user) });
    }
    return json({ message, ...snapshot(app, user.id) }, status);
}

const getRequest = (app, id) => app.one('SELECT * FROM contact_requests WHERE id = ?', toInt(id));

async function acceptRequest(app, request, params) {
    const user = requireUser(app, request);
    const req = getRequest(app, params.id);
    if (!req || req.to_id !== user.id || req.hidden) return err(404, 'Request not found');
    connect(app, req.from_id, user.id);
    app.sendUser(req.from_id, { type: 'request_accepted', user: publicUser(user) });
    contactsChanged(app, user.id, req.from_id);
    return json(snapshot(app, user.id));
}

async function declineRequest(app, request, params) {
    const user = requireUser(app, request);
    const req = getRequest(app, params.id);
    if (!req || req.to_id !== user.id || req.hidden) return err(404, 'Request not found');
    app.run('UPDATE contact_requests SET hidden = 1 WHERE id = ?', req.id); // sender still sees "pending"
    return json(snapshot(app, user.id));
}

async function cancelRequest(app, request, params) {
    const user = requireUser(app, request);
    const req = getRequest(app, params.id);
    if (!req || req.from_id !== user.id) return err(404, 'Request not found');
    app.run('DELETE FROM contact_requests WHERE id = ?', req.id);
    if (req.to_id && !req.hidden) app.sendUser(req.to_id, { type: 'contacts_changed' });
    return json(snapshot(app, user.id));
}

/* ---------- invites ---------- */

const inviteJson = (r) => ({ code: formatCode(r.code), createdAt: r.created_at, expiresAt: r.expires_at });

const activeInvites = (app, userId) => app.all(
    'SELECT * FROM invites WHERE owner_id = ? AND used_by IS NULL AND revoked = 0 AND expires_at > ? ORDER BY created_at DESC',
    userId, now()).map(inviteJson);

async function listInvites(app, request) {
    const user = requireUser(app, request);
    return json({ invites: activeInvites(app, user.id) });
}

function randomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return [...bytes].map(b => INVITE_ALPHABET[b % INVITE_ALPHABET.length]).join('');
}

async function createInvite(app, request) {
    const user = requireUser(app, request);
    if (activeInvites(app, user.id).length >= MAX_ACTIVE_INVITES) {
        return err(429, `You have ${MAX_ACTIVE_INVITES} unused invites. Cancel some first.`);
    }
    let code = randomCode();
    for (let i = 0; i < 5 && app.one('SELECT code FROM invites WHERE code = ?', code); i++) code = randomCode();
    const row = { code, created_at: now(), expires_at: now() + INVITE_DAYS * 86400 };
    app.run('INSERT INTO invites (code, owner_id, created_at, expires_at) VALUES (?, ?, ?, ?)', code, user.id, row.created_at, row.expires_at);
    return json({ invite: inviteJson(row), invites: activeInvites(app, user.id) }, 201);
}

async function revokeInvite(app, request, params) {
    const user = requireUser(app, request);
    app.run('UPDATE invites SET revoked = 1 WHERE code = ? AND owner_id = ?', normalizeCode(decodeURIComponent(params.code)), user.id);
    return json({ invites: activeInvites(app, user.id) });
}

function usableInvite(app, code) {
    if (code.length !== 8) return null;
    return app.one(
        `SELECT i.*, u.display_name, u.username, u.lang FROM invites i JOIN users u ON u.id = i.owner_id
         WHERE i.code = ? AND i.used_by IS NULL AND i.revoked = 0 AND i.expires_at > ?`, code, now());
}

const INVALID = 'This invite is not valid. It may have expired, been used already, or been cancelled.';

async function previewInvite(app, request, params) {
    if (!redeemLimiter.allow(`ip${request.headers.get('X-Client-IP') || ''}`)) return err(429, 'Too many attempts. Wait a few minutes.');
    const inv = usableInvite(app, normalizeCode(decodeURIComponent(params.code)));
    if (!inv) return err(404, INVALID);
    return json({ from: { displayName: inv.display_name, username: inv.username, lang: inv.lang }, expiresAt: inv.expires_at });
}

async function acceptInvite(app, request, params) {
    const user = requireUser(app, request);
    if (!redeemLimiter.allow(`u${user.id}`)) return err(429, 'Too many attempts. Wait a few minutes.');
    const inv = usableInvite(app, normalizeCode(decodeURIComponent(params.code)));
    if (!inv) return err(404, INVALID);
    if (inv.owner_id === user.id) return err(400, 'This is your own invite. Send it to the person you want to talk to.');
    if (isBlockedEitherWay(app, inv.owner_id, user.id)) return err(404, 'This invite is not valid.');
    const changed = app.run('UPDATE invites SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL', user.id, now(), inv.code);
    if (!changed) return err(404, 'This invite was just used by someone else.');
    connect(app, inv.owner_id, user.id);
    const owner = app.one('SELECT * FROM users WHERE id = ?', inv.owner_id);
    app.sendUser(inv.owner_id, { type: 'invite_accepted', user: publicUser(user) });
    contactsChanged(app, inv.owner_id, user.id);
    return json({ contact: publicUser(owner), ...snapshot(app, user.id) });
}

/* ---------- blocking ---------- */

function blockedList(app, userId) {
    return app.all('SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC', userId)
        .map(publicUser);
}

async function listBlocks(app, request) {
    const user = requireUser(app, request);
    return json({ blocked: blockedList(app, user.id) });
}

async function blockUser(app, request) {
    const user = requireUser(app, request);
    const data = await readJson(request);
    const otherId = toInt(data.userId);
    if (otherId === null) return err(400, 'Missing user');
    if (otherId === user.id || !app.one('SELECT id FROM users WHERE id = ?', otherId)) return err(404, 'User not found');
    app.run('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', user.id, otherId, now());
    disconnect(app, user.id, otherId);
    app.run('DELETE FROM contact_requests WHERE from_id = ? AND to_id = ?', user.id, otherId);
    // Their request to me stays "pending" on their side, so they can't tell they were blocked.
    app.run('UPDATE contact_requests SET hidden = 1 WHERE from_id = ? AND to_id = ?', otherId, user.id);
    app.endCallsBetween(user.id, otherId);
    contactsChanged(app, user.id, otherId);
    return json(snapshot(app, user.id));
}

async function unblockUser(app, request, params) {
    const user = requireUser(app, request);
    app.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', user.id, toInt(params.id));
    return json({ blocked: blockedList(app, user.id) });
}

export const routes = [
    ['GET', /^\/api\/contacts$/, getContacts],
    ['DELETE', /^\/api\/contacts\/(?<id>\d+)$/, removeContact],
    ['POST', /^\/api\/requests$/, sendRequest],
    ['POST', /^\/api\/requests\/(?<id>\d+)\/accept$/, acceptRequest],
    ['POST', /^\/api\/requests\/(?<id>\d+)\/decline$/, declineRequest],
    ['DELETE', /^\/api\/requests\/(?<id>\d+)$/, cancelRequest],
    ['GET', /^\/api\/invites$/, listInvites],
    ['POST', /^\/api\/invites$/, createInvite],
    ['DELETE', /^\/api\/invites\/(?<code>[^/]+)$/, revokeInvite],
    ['GET', /^\/api\/invites\/(?<code>[^/]+)\/preview$/, previewInvite],
    ['POST', /^\/api\/invites\/(?<code>[^/]+)\/accept$/, acceptInvite],
    ['GET', /^\/api\/blocks$/, listBlocks],
    ['POST', /^\/api\/blocks$/, blockUser],
    ['DELETE', /^\/api\/blocks\/(?<id>\d+)$/, unblockUser],
];
