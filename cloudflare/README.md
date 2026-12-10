# VoxTranslate on Cloudflare Workers

This folder is the Cloudflare version of the server. It uses the same pages (`../public`), the same API and the same calling protocol as the Python server in `../backend`, so everything works the same in the browser.

How it runs:
- **Pages, scripts and styles** are served as Cloudflare static assets, which are free and unlimited.
- **`/api/*`, `/ws`, `/healthz`** go to **one Durable Object** (`VoxtApp`). It holds the whole app: a built-in SQLite database (users, contacts, calls, transcripts) plus the live connections for online status, ringing and calls.
- Connections use Cloudflare's WebSocket Hibernation, so the object can sleep between messages without hanging up. Unanswered calls are timed out with the object's alarm.

It runs on the **Workers Free plan**, with daily limits.

## Deploy from GitHub (Workers Builds)

In the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**, pick your repo, then set:

| Setting | Value |
|---|---|
| Root directory | `cloudflare` |
| Build command | `npm install` |
| Deploy command | `npx wrangler deploy` |
| Worker / project name | `voxtranslate` (same as `name` in `wrangler.jsonc`) |

Every push to `main` then redeploys. Your address will be `https://voxtranslate.<your-subdomain>.workers.dev`.

## Deploy from your PC instead

You need Node.js 18+.
```bash
cd cloudflare
npm install
npx wrangler login      # opens the browser once
npx wrangler deploy
```

## Run locally (Cloudflare's simulator)
```bash
cd cloudflare && npm install && npx wrangler dev     # http://localhost:8787
```

## Notes
- **Data** lives in the Durable Object's storage on Cloudflare, not in `data/voxt.db`. Accounts on your PC/VM server aren't copied over automatically.
  If you want them moved, ask and an import step can be added. Password hashes are compatible.
- Logs: dashboard → your Worker → **Logs**, or `npx wrangler tail`.
- One Durable Object serves everyone. That's plenty for personal use or a small group, and it keeps "who's online" and ringing simple and exact.
- Free plan: if a daily limit is reached, requests fail until midnight UTC. The Workers Paid plan removes that.
