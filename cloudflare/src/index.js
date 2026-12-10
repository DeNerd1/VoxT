/**
 * Worker entry point. Pages, scripts and styles are served as static assets from ../public
 * (Cloudflare handles those before this code runs). /api/*, /ws and /healthz are passed to
 * the single VoxtApp Durable Object, which holds all data and live connections.
 */
export { VoxtApp } from './app.js';

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname.startsWith('/api/') || url.pathname === '/ws' || url.pathname === '/healthz') {
            const headers = new Headers(request.headers);
            headers.set('X-Client-IP', request.headers.get('CF-Connecting-IP') || '');
            const stub = env.APP.get(env.APP.idFromName('main'));
            return stub.fetch(new Request(request, { headers }));
        }
        if (url.pathname === '/') {
            return env.ASSETS.fetch(new Request(new URL('/index.html', url), request));
        }
        return env.ASSETS.fetch(request);
    },
};
