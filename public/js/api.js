/** Talking to the VoxTranslate server: accounts, contacts, call history. */
import { STORAGE_KEYS } from './config.js';
import { storageSet, storageRemove } from './storage.js';

export class ApiError extends Error {
    constructor(message, status) {
        super(message);
        this.status = status;
    }
}

export async function api(method, path, body) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
    }
    let res;
    try {
        res = await fetch(path, opts);
    } catch {
        throw new ApiError('Cannot reach the server. Is it running?', 0);
    }
    let data = null;
    try { data = await res.json(); } catch { /* empty or non-JSON */ }
    if (!res.ok) {
        if (!data && (res.status === 404 || res.status === 405)) {
            const local = ['localhost', '127.0.0.1'].includes(location.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname);
            throw new ApiError(local
                ? 'The VoxTranslate server isn\'t running. Start it with start-server.bat.'
                : 'This website only has the pages, not the VoxTranslate server (static hosts like Vercel or Netlify can\'t run it). See "Hosting" in the README.', res.status);
        }
        throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
    }
    return data;
}

let mePromise = null;

/** The logged-in user, or null. Cached per page load. */
export function getMe({ refresh = false } = {}) {
    if (!mePromise || refresh) {
        mePromise = api('GET', '/api/me')
            .then(d => { syncLocalSettings(d.user); return d.user; })
            .catch(() => null);
    }
    return mePromise;
}

/** Use on pages that need an account; sends visitors to the login page. */
export async function requireLogin() {
    const me = await getMe();
    if (!me) {
        const next = encodeURIComponent(location.pathname + location.search);
        location.replace(`login.html?next=${next}`);
        return new Promise(() => {}); // page is navigating away
    }
    return me;
}

export async function logout() {
    try { await api('POST', '/api/auth/logout'); } catch { /* ignore */ }
    storageRemove(STORAGE_KEYS.geminiKey);
    location.href = 'login.html';
}

/** The translator reads the Gemini key from localStorage; keep it in step with the account. */
export function syncLocalSettings(user) {
    if (!user) return;
    if (user.geminiKey) storageSet(STORAGE_KEYS.geminiKey, user.geminiKey);
    else storageRemove(STORAGE_KEYS.geminiKey);
}

export const initials = (name) => (String(name || '?').trim()[0] || '?').toUpperCase();
