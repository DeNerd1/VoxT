# VoxTranslate

Call people in your own language: you speak Swedish, they hear English, and the other way round. It runs in the browser with a small Python server and a SQLite database.

- **Accounts:** sign up and log in with a username and password.
- **Private by design:** only mutual contacts can see each other online or call. You connect with an **invite link/code** or a **contact request** the other person must accept. There's no user search, and you can block anyone.
- **Calling:** tap a contact and their browser rings, with Accept/Decline. You get live translated voice, subtitles and optional video.
- **Call history:** who, when and how long, plus the full transcript of what was said and what each person heard.
- **Profile:** your name, language, voice speed and Gemini key, saved to your account so they follow you to any device.
- **Translator:** speak or type and hear the translation. No account needed.

## Start it (Windows; for Linux see "Hosting → Option C")

1. Install **Python 3.8+** from python.org (tick **"Add python.exe to PATH"**).
2. Double-click **`start-server.bat`**. The first start sets things up and needs internet.
3. Open **http://localhost:8000**.

Other options: `start-server.bat --port 9000`. On Mac/Linux: `python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python server.py`.

Use **Chrome, Edge or Safari**, because they have speech recognition.

## Connecting with someone

On the **Calls** page, tap **Add contact**. There are three ways:

1. **Invite link (recommended):** tap *Create invite link* and send the link or the 8-letter code by text, email or chat.
   When they open it and log in or sign up, you're connected. Each link works **once** and expires after **7 days**. You can cancel unused links.
2. **Enter code:** if someone sent you a code, type it here.
3. **Username:** send a contact request to an exact username. They must **accept** before you can call each other.
   For privacy, you're never told whether a username exists, has requests turned off, declined or blocked you. It just stays "pending".

Only contacts can call you, and the server enforces this. To stop someone, use **⋮ → Block** on a contact or **Block** on a request.
Under **Account → Privacy** you can turn off username requests completely, so only your invite links work, and unblock people.

## Calling

When a contact is online (green dot), tap the green phone button and their browser rings.

Calls are **full duplex**: both of you can talk at any time, like a normal phone call.
- While someone talks, you see their words live as a subtitle, then hear the translation when they finish a sentence.
- **Without headphones**, your mic also hears the translation from your speakers. The app recognises its own translation and drops it, so it isn't sent back.
  If the other person still hears their own words repeated, tick **Take turns** under the call screen. Your mic then pauses while a translation plays.
- **Their voice** button: hear the other person's real voice quietly under the translation, like a TV interpreter. It gets quieter while the translation speaks.
  Use headphones with this, or your mic will pick up their voice. Your real voice is only sent when the other person turns this on.

The person being called must have the Calls page open, in any tab. The ring sound only plays after you have clicked once on the page, which is a browser rule. A banner reminds you.
Invite links point to the address you opened the app with. If that is `localhost`, open the app by your PC's network address or an https site before making links for others, or just send the code.

## Using it from another PC or phone on your network

1. Run **`allow-firewall.ps1`** once (right-click → Run with PowerShell). It opens port 8000 and shows your PC's address.
2. On the other device, browsers only allow the mic on **https** or `localhost`. For testing on another PC with Chrome or Edge:
   open `chrome://flags/#unsafely-treat-insecure-origin-as-secure` (Edge: `edge://flags/...`), enable it,
   add `http://YOUR-PC-IP:8000`, and relaunch.
3. For phones, use https. The easiest way is `start-public.bat` (see Hosting below).
   Or put `cert.pem` and `key.pem` in a `certs` folder and the server switches to https automatically.

Video connects directly between the two browsers. On some strict networks only the voice translation works, not the video.

## Hosting (putting it on the internet)

VoxTranslate is an always-on server: it keeps live connections open for ringing and calls, remembers who is online, and saves to a SQLite file.
So it needs a host that **runs a normal server with a permanent disk**.

**Not suitable:** Vercel, Netlify, GitHub Pages and other static hosts. They only serve the pages. For Cloudflare, use Option D below.
You'll see *"This website only has the pages, not the VoxTranslate server"*. Vercel can't keep a SQLite file, its live connections are cut after a few minutes, and visitors can land on different server copies.

### Option A: from your own PC with a free public link (quickest)
1. Run `start-server.bat`.
2. Run `start-public.bat`. The first time, it installs Cloudflare's free `cloudflared` tool.
3. It prints an address like `https://random-words.trycloudflare.com`. Open it on any phone or computer. It's https, so mic and camera work everywhere.

Your data stays on your PC. The address changes each time, and it only works while your PC and both windows are running. This is good for testing with real people.

### Option B: a cloud host that runs containers
Use the included **Dockerfile** on a host that supports Docker **and a persistent disk/volume**, for example Railway, Fly.io, Render (paid plan with a disk), or any small VPS.
- Mount the disk at **`/data`**. That's where `voxt.db` lives. Without a disk, every restart or redeploy wipes all accounts.
- The host gives the server its port through `PORT`. Health check: `GET /healthz`.
- Run **one** instance only. Who's online and active calls are kept in that server's memory.
- Free tiers that "sleep" when idle can't ring you while asleep, and the first visit takes a while to wake them up.

### Option C: your own Linux server / cloud VM (Ubuntu or Debian)
The `.bat` files are for Windows. On Linux, use the `.sh` scripts.

**Quick test** (runs in the foreground; stop with Ctrl+C):
```bash
git clone https://github.com/DeNerd1/VoxT.git && cd VoxT
bash start-server.sh            # then open http://<vm-ip>:8000 (open port 8000 in the VM firewall)
```
The mic only works on https, so use this just to check that it runs.

**Real setup with https, always on:**
```bash
sudo bash deploy/setup-linux.sh
```
This one command:
- installs what's needed
- copies the app to `/opt/voxtranslate`, with your data in `/var/lib/voxtranslate`
- runs it as a background service `voxtranslate`, which starts on boot and restarts if it crashes
- puts **Caddy** in front with a free https certificate

With no domain, it uses a free name that points to your VM, like `https://1-2-3-4.sslip.io`. With your own domain:
`sudo bash deploy/setup-linux.sh --domain talk.example.com` (point the domain's DNS A record at the VM first).

Before running it, open **ports 80 and 443 (TCP)** in your cloud provider's firewall / security group. Caddy needs them to get the certificate.

- **Update:** `git pull && sudo bash deploy/setup-linux.sh`. Your accounts and history are kept.
- **Logs:** `sudo journalctl -u voxtranslate -f`
- **Restart:** `sudo systemctl restart voxtranslate`
- **Move your data from the PC:** copy `data/voxt.db` into the cloned folder's `data/` before the first setup run. It's imported once.

### Option D: Cloudflare Workers (no server to look after)
The `cloudflare/` folder is a version of the server built for Cloudflare Workers + Durable Objects. It runs on the free plan and uses the same pages.
Deploy it from GitHub with **Root directory `cloudflare`**, **Build command `npm install`**, **Deploy command `npx wrangler deploy`**.
You get an address like `https://voxtranslate.<you>.workers.dev`. Details are in [`cloudflare/README.md`](cloudflare/README.md).
(Vercel and Cloudflare Pages alone still can't run it. It needs the Worker in `cloudflare/`.)

## Where things are saved

- **`data/voxt.db`** is the SQLite database (users, contacts, calls, transcripts). It is created automatically. Back up this one file to keep everything.
- Passwords are stored hashed (PBKDF2-SHA256), never as plain text.
- The Gemini key is stored in your account so it works on all your devices.
- `data/`, `.venv/` and `certs/` are in `.gitignore`, so they are not pushed to GitHub.

## Project layout

```
server.py              Starts the server (python server.py --port 8000)
requirements.txt       Python package: aiohttp
backend/
  app.py               Web app setup: API, WebSocket, serves public/
  api.py               REST API: sign up/login, profile, call history
  social.py            Contacts, invites, contact requests, blocking (who can reach whom)
  realtime.py          WebSocket: online status, ringing, relaying calls, video signalling
  auth.py              Password hashing, sessions (cookie), rate limits
  db.py                SQLite schema and helpers
public/                Everything the browser loads
  index.html           Translator
  call.html            Calls: contacts, history, incoming call, call screen
  login.html           Log in / sign up
  invite.html          Landing page for invite links
  account.html         Profile, password, log out, delete account
  css/styles.css
  js/                  Page scripts and shared modules
start-server.bat       Windows: sets up and starts the server
start-public.bat       Windows: free temporary public https link to your running server
start-server.sh        Linux/macOS: same as start-server.bat
deploy/setup-linux.sh  Linux server: installs as a service with https (Caddy)
Dockerfile             For hosting on container platforms (mount a disk at /data)
cloudflare/            Cloudflare Workers version of the server (same pages and API)
allow-firewall.ps1     Windows: opens port 8000 for other devices
```

## API overview

| Method | Path | What it does |
|---|---|---|
| POST | `/api/auth/signup` | Create account `{username, displayName, password, lang}` |
| POST | `/api/auth/login` | Log in `{username, password}` |
| POST | `/api/auth/logout` | Log out |
| GET/PATCH/DELETE | `/api/me` | Read / update / delete your profile |
| POST | `/api/me/password` | Change password `{current, new}` |
| GET | `/api/contacts` | Your contacts + pending requests (in/out) |
| DELETE | `/api/contacts/{id}` | Remove contact (both sides) |
| POST | `/api/requests` | Send request `{username}` (always answers "pending") |
| POST | `/api/requests/{id}/accept` · `/decline` | Answer a request |
| DELETE | `/api/requests/{id}` | Cancel your request |
| GET/POST | `/api/invites` | Your unused invites / create one |
| DELETE | `/api/invites/{code}` | Cancel an invite |
| GET | `/api/invites/{code}/preview` | Who sent it (works logged out) |
| POST | `/api/invites/{code}/accept` | Use an invite |
| GET/POST | `/api/blocks` | Blocked people / block `{userId}` |
| DELETE | `/api/blocks/{id}` | Unblock |
| GET | `/api/calls` | Call history |
| GET | `/api/calls/{id}` | One call with its transcript |
| WS | `/ws` | Online status, ringing and calls |
