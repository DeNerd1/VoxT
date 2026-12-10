/** Small helpers shared by the Durable Object code. */

export const now = () => Math.floor(Date.now() / 1000);

export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

export function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            ...headers,
        },
    });
}

export const err = (status, message) => json({ error: message }, status);

/** Requiring a JSON body also blocks cross-site form posts (CSRF). */
export async function readJson(request) {
    const type = (request.headers.get('Content-Type') || '').split(';')[0].trim();
    if (type !== 'application/json') throw new HttpError(415, 'Expected JSON');
    let data;
    try {
        data = await request.json();
    } catch {
        throw new HttpError(400, 'Invalid JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, 'Invalid JSON');
    return data;
}

export function randomToken(bytes = 32) {
    const b = crypto.getRandomValues(new Uint8Array(bytes));
    return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const toHex = (buf) => [...new Uint8Array(buf)].map(x => x.toString(16).padStart(2, '0')).join('');

export function fromHex(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
}

export const str = (v) => (v === undefined || v === null ? '' : String(v));

export function toInt(v) {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
}
