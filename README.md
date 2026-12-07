# VoxTranslate

Two browser apps in one folder, no install or build step:

- **Translator** (`index.html`): speak or type, get the translation, hear it read aloud.
- **Call** (`call.html`): a two-person call. Each person speaks their own language and the other hears it in theirs, with subtitles and optional video.

## Run it on your PC

1. Install Python 3 if you don't have it (python.org, tick "Add to PATH").
2. Double-click **`start-server.bat`** (or run `python -m http.server 8000 --bind 0.0.0.0` in this folder).
3. Open **http://localhost:8000** in Chrome or Edge.

Use Chrome, Edge or Safari: they have speech recognition. Firefox does not.

## Test a call with another PC on your network

1. On the PC running the server, run **`allow-firewall.ps1`** once. Right-click it and choose **Run with PowerShell** as administrator. This opens port 8000 in Windows Firewall.
2. Find this PC's address: run `ipconfig` and use the **IPv4 Address** under Wi-Fi or Ethernet (e.g. `192.168.1.50`).
3. On the **other** PC, the browser blocks the mic on plain `http://` addresses. Allow it once:
   - Open `chrome://flags/#unsafely-treat-insecure-origin-as-secure` (Edge: `edge://flags/#unsafely-treat-insecure-origin-as-secure`)
   - Set it to **Enabled**, add `http://192.168.1.50:8000` (your address), click **Relaunch**.
4. PC 1: open `http://localhost:8000/call.html`, then **Start call**.
   PC 2: open `http://192.168.1.50:8000/call.html`, type the **code**, then **Join call**.

## Use it with phones or people elsewhere

The mic and camera need an **https** address. The easiest way to get one:
go to **https://app.netlify.com/drop**, drag this whole folder onto the page and you get a free https link.
Open it on both devices.

## How the call works

- Each side turns speech into text in its own language (browser speech recognition).
- The text is sent directly to the other person (WebRTC data channel via PeerJS; the free PeerJS server is only used to find each other).
- The receiver translates it into their language, reads it aloud and shows a subtitle.
- Your mic pauses while a translation is being read to you, so it doesn't pick up the other voice. Take turns, like a walkie-talkie.
- The camera sends only video. Each person hears the translated voice instead of the real voice.

## Voices

- If your computer has a voice for the language (e.g. Swedish), it is used.
- If not, the app uses Google's online voice so the pronunciation is still correct.
- If that is blocked, it falls back to the browser's default voice.
- Best quality: use **Microsoft Edge** (natural online voices), or install voices in Windows:
  Settings → Time & language → Speech → Add voices.

## Translation

- Free by default (Google public endpoint, then MyMemory).
- Optional: click **Gemini key** on the translator page and paste a Google Gemini API key for more natural translations. The key stays in your browser; both pages use it.

## Files

```
index.html               Translator page
call.html                Call page
css/styles.css           Extra styles (Tailwind is loaded from CDN)
js/config.js             Languages, sample phrases, settings
js/storage.js            Safe localStorage helpers
js/translation-engines.js  translate(): Gemini or free engines
js/tts-core.js           Text-to-speech with voice choice and online fallback
js/ui.js                 Toasts, clipboard, shared helpers
js/translator-app.js     Translator page logic
js/call.js               Call page logic
js/tailwind.config.js    Tailwind CDN config
start-server.bat         Starts a local web server on port 8000
allow-firewall.ps1       Opens port 8000 in Windows Firewall
```

## Next step

Phone-number accounts with a phone that rings like WhatsApp need a backend (e.g. Firebase) and eventually a native app.
