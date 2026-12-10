/** Passwords, sessions and the logged-in user. */
import { pbkdf2Async } from '@noble/hashes/pbkdf2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { now, randomToken, toHex, fromHex } from './util.js';

export const SESSION_COOKIE = 'voxt_session';
const SESSION_DAYS = 30;
// Cloudflare's built-in PBKDF2 supports up to 100,000 iterations. Accounts imported from the
// Python server (240,000) are checked with a pure-JS implementation and upgraded on login.
export const PBKDF2_ITERATIONS = 100000;
export const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;

export async function hashPassword(password, saltHex = null, iterations = PBKDF2_ITERATIONS) {
    saltHex = saltHex || toHex(crypto.getRandomValues(new Uint8Array(16)));
    const salt = fromHex(saltHex);
    const pw = new TextEncoder().encode(password);
    let hash;
    if (iterations <= 100000) {
        const key = await crypto.subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits']);
        hash = toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
    } else {
        hash = toHex(await pbkdf2Async(sha256, pw, salt, { c: iterations, dkLen: 32 }));
    }
    return { hash, salt: saltHex, iterations };
}

function safeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

export async function verifyPassword(password, user) {
    const { hash } = await hashPassword(password, user.password_salt, user.password_iter || PBKDF2_ITERATIONS);
    return safeEqual(hash, user.password_hash);
}

export function createSession(app, userId) {
    const token = randomToken(32);
    app.run('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        token, userId, now(), now() + SESSION_DAYS * 86400);
    return token;
}

export function readCookie(request, name) {
    const header = request.headers.get('Cookie') || '';
    for (const part of header.split(';')) {
        const i = part.indexOf('=');
        if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
    }
    return null;
}

export function userFromRequest(app, request) {
    const token = readCookie(request, SESSION_COOKIE);
    if (!token) return null;
    return app.one(
        'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?',
        token, now());
}

export const isHttps = (request) => new URL(request.url).protocol === 'https:'
    || (request.headers.get('X-Forwarded-Proto') || '').split(',')[0].trim() === 'https';

export function sessionCookie(request, token) {
    const parts = [`${SESSION_COOKIE}=${token}`, `Max-Age=${SESSION_DAYS * 86400}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
    if (isHttps(request)) parts.push('Secure');
    return parts.join('; ');
}

export const clearCookie = () => `${SESSION_COOKIE}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`;

export const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, lang: u.lang });

export const privateUser = (u) => ({
    ...publicUser(u),
    speechRate: u.speech_rate,
    geminiKey: u.gemini_key,
    allowRequests: !!u.allow_requests,
});

/** Allow `limit` attempts per `windowSec` per key (in memory; resets if the object sleeps). */
export class RateLimiter {
    constructor(limit, windowSec) {
        this.limit = limit;
        this.window = windowSec * 1000;
        this.hits = new Map();
    }

    allow(key) {
        const t = Date.now();
        const list = (this.hits.get(key) || []).filter(x => t - x < this.window);
        if (list.length >= this.limit) { this.hits.set(key, list); return false; }
        list.push(t);
        this.hits.set(key, list);
        if (this.hits.size > 5000) this.hits.clear();
        return true;
    }
}
