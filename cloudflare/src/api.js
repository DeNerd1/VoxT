/** REST API: accounts, profile, call history. Mirrors backend/api.py. */
import {
    hashPassword, verifyPassword, createSession, userFromRequest, sessionCookie, clearCookie,
    publicUser, privateUser, readCookie, SESSION_COOKIE, USERNAME_RE, PBKDF2_ITERATIONS, RateLimiter,
} from './auth.js';
import { json, err, readJson, HttpError, now, str, toInt } from './util.js';

export const LANG_CODES = new Set([
    'en-US', 'fr-FR', 'es-ES', 'de-DE', 'it-IT', 'sv-SE', 'pt-PT', 'nl-NL',
    'ja-JP', 'ko-KR', 'zh-CN', 'ar-SA', 'hi-IN', 'pl-PL', 'tr-TR',
]);

const loginLimiter = new RateLimiter(10, 300);
const signupLimiter = new RateLimiter(5, 3600);

export function requireUser(app, request) {
    const user = userFromRequest(app, request);
    if (!user) throw new HttpError(401, 'Please log in');
    return user;
}

export const clientIp = (request) => request.headers.get('X-Client-IP') || 'unknown';

const cleanDisplayName = (value, fallback) => str(value).split(/\s+/).filter(Boolean).join(' ').slice(0, 40) || fallback;

/* ---------- auth ---------- */

async function signup(app, request) {
    const data = await readJson(request);
    if (!signupLimiter.allow(clientIp(request))) return err(429, 'Too many sign-ups from this network. Try again later.');
    const username = str(data.username).trim();
    const password = str(data.password);
    const lang = LANG_CODES.has(data.lang) ? data.lang : 'en-US';
    if (!USERNAME_RE.test(username)) return err(400, 'Username must be 3–20 letters, numbers or _');
    if (password.length < 8) return err(400, 'Password must be at least 8 characters');
    if (app.one('SELECT id FROM users WHERE username = ?', username)) return err(409, 'That username is taken');
    const pw = await hashPassword(password);
    const user = app.one(
        'INSERT INTO users (username, display_name, password_hash, password_salt, password_iter, lang, created_at) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *',
        username, cleanDisplayName(data.displayName, username), pw.hash, pw.salt, pw.iterations, lang, now());
    const token = createSession(app, user.id);
    return json({ user: privateUser(user) }, 201, { 'Set-Cookie': sessionCookie(request, token) });
}

async function login(app, request) {
    const data = await readJson(request);
    if (!loginLimiter.allow(clientIp(request))) return err(429, 'Too many login attempts. Wait a few minutes and try again.');
    const user = app.one('SELECT * FROM users WHERE username = ?', str(data.username).trim());
    if (!user || !(await verifyPassword(str(data.password), user))) return err(401, 'Wrong username or password');
    // Upgrade imported/older hashes to this server's format.
    if (user.password_iter !== PBKDF2_ITERATIONS) {
        const pw = await hashPassword(str(data.password));
        app.run('UPDATE users SET password_hash = ?, password_salt = ?, password_iter = ? WHERE id = ?',
            pw.hash, pw.salt, pw.iterations, user.id);
    }
    const token = createSession(app, user.id);
    return json({ user: privateUser(user) }, 200, { 'Set-Cookie': sessionCookie(request, token) });
}

async function logout(app, request) {
    const token = readCookie(request, SESSION_COOKIE);
    if (token) app.run('DELETE FROM sessions WHERE token = ?', token);
    return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
}

/* ---------- profile ---------- */

async function me(app, request) {
    const user = userFromRequest(app, request);
    return json({ user: user ? privateUser(user) : null });
}

async function updateMe(app, request) {
    const user = requireUser(app, request);
    const data = await readJson(request);
    const fields = {};
    if ('displayName' in data) fields.display_name = cleanDisplayName(data.displayName, user.username);
    if ('lang' in data) {
        if (!LANG_CODES.has(data.lang)) return err(400, 'Unknown language');
        fields.lang = data.lang;
    }
    if ('speechRate' in data) {
        const r = Number(data.speechRate);
        if (!Number.isFinite(r)) return err(400, 'Invalid voice speed');
        fields.speech_rate = Math.min(2, Math.max(0.5, r));
    }
    if ('allowRequests' in data) fields.allow_requests = data.allowRequests ? 1 : 0;
    if ('geminiKey' in data) fields.gemini_key = str(data.geminiKey).trim().slice(0, 200);
    const keys = Object.keys(fields);
    if (keys.length) {
        app.run(`UPDATE users SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => fields[k]), user.id);
    }
    const updated = app.one('SELECT * FROM users WHERE id = ?', user.id);
    app.profileChanged(updated);
    return json({ user: privateUser(updated) });
}

async function changePassword(app, request) {
    const user = requireUser(app, request);
    const data = await readJson(request);
    if (!(await verifyPassword(str(data.current), user))) return err(400, 'Current password is wrong');
    const next = str(data.new);
    if (next.length < 8) return err(400, 'New password must be at least 8 characters');
    const pw = await hashPassword(next);
    app.run('UPDATE users SET password_hash = ?, password_salt = ?, password_iter = ? WHERE id = ?',
        pw.hash, pw.salt, pw.iterations, user.id);
    // Log out every other device.
    app.run('DELETE FROM sessions WHERE user_id = ? AND token != ?', user.id, readCookie(request, SESSION_COOKIE) || '');
    return json({ ok: true });
}

async function deleteMe(app, request) {
    const user = requireUser(app, request);
    const data = await readJson(request);
    if (!(await verifyPassword(str(data.password), user))) return err(400, 'Password is wrong');
    app.disconnectUser(user.id);
    const id = user.id;
    app.transaction(() => {
        app.run('DELETE FROM sessions WHERE user_id = ?', id);
        app.run('DELETE FROM contacts WHERE owner_id = ? OR contact_id = ?', id, id);
        app.run('DELETE FROM contact_requests WHERE from_id = ? OR to_id = ?', id, id);
        app.run('DELETE FROM invites WHERE owner_id = ?', id);
        app.run('UPDATE invites SET used_by = NULL WHERE used_by = ?', id);
        app.run('DELETE FROM blocks WHERE blocker_id = ? OR blocked_id = ?', id, id);
        app.run('DELETE FROM call_messages WHERE call_id IN (SELECT id FROM calls WHERE caller_id = ? OR callee_id = ?)', id, id);
        app.run('DELETE FROM calls WHERE caller_id = ? OR callee_id = ?', id, id);
        app.run('DELETE FROM users WHERE id = ?', id);
    });
    return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
}

/* ---------- call history ---------- */

function callSummary(row, meId) {
    const outgoing = row.caller_id === meId;
    const duration = row.answered_at && row.ended_at ? Math.max(0, row.ended_at - row.answered_at) : 0;
    return {
        id: row.id,
        direction: outgoing ? 'outgoing' : 'incoming',
        status: row.status,
        startedAt: row.started_at,
        answeredAt: row.answered_at,
        endedAt: row.ended_at,
        duration,
        myLang: outgoing ? row.caller_lang : row.callee_lang,
        otherLang: outgoing ? row.callee_lang : row.caller_lang,
        other: { id: row.other_id, username: row.other_username, displayName: row.other_display_name },
        messageCount: row.message_count || 0,
    };
}

const CALL_SELECT = `
SELECT c.*, o.id AS other_id, o.username AS other_username, o.display_name AS other_display_name,
       (SELECT COUNT(*) FROM call_messages m WHERE m.call_id = c.id) AS message_count
FROM calls c
JOIN users o ON o.id = CASE WHEN c.caller_id = ? THEN c.callee_id ELSE c.caller_id END`;

async function callHistory(app, request) {
    const user = requireUser(app, request);
    const limit = Math.min(200, Math.max(1, toInt(new URL(request.url).searchParams.get('limit')) || 50));
    const rows = app.all(
        `${CALL_SELECT} WHERE (c.caller_id = ? OR c.callee_id = ?) AND c.status NOT IN ('ringing', 'answered')
         ORDER BY c.started_at DESC, c.id DESC LIMIT ?`, user.id, user.id, user.id, limit);
    return json({ calls: rows.map(r => callSummary(r, user.id)) });
}

async function callDetail(app, request, params) {
    const user = requireUser(app, request);
    const row = app.one(`${CALL_SELECT} WHERE c.id = ? AND (c.caller_id = ? OR c.callee_id = ?)`,
        user.id, toInt(params.id), user.id, user.id);
    if (!row) return err(404, 'Call not found');
    const msgs = app.all('SELECT * FROM call_messages WHERE call_id = ? ORDER BY id', row.id);
    return json({
        call: callSummary(row, user.id),
        messages: msgs.map(m => ({ mine: m.sender_id === user.id, text: m.text, lang: m.lang, translated: m.translated, at: m.created_at })),
    });
}

export const routes = [
    ['POST', /^\/api\/auth\/signup$/, signup],
    ['POST', /^\/api\/auth\/login$/, login],
    ['POST', /^\/api\/auth\/logout$/, logout],
    ['GET', /^\/api\/me$/, me],
    ['PATCH', /^\/api\/me$/, updateMe],
    ['DELETE', /^\/api\/me$/, deleteMe],
    ['POST', /^\/api\/me\/password$/, changePassword],
    ['GET', /^\/api\/calls$/, callHistory],
    ['GET', /^\/api\/calls\/(?<id>\d+)$/, callDetail],
];

export { publicUser, privateUser };
