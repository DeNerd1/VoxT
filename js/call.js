/**
 * Two-person translated call.
 * Each side recognises speech in its own language and sends the TEXT over a
 * peer-to-peer data channel (PeerJS). The receiver translates it into its own
 * language and reads it aloud, then sends the translation back so the speaker
 * can see what the other person heard. Video (optional) is sent without audio,
 * because each person hears the translated voice instead.
 */
import { LANGUAGES, STORAGE_KEYS, findLanguage } from './config.js';
import { storageGet, storageSet } from './storage.js';
import { translate } from './translation-engines.js';
import { initVoices, describeVoice, speak, stopTts } from './tts-core.js';
import { refreshIcons, showToast as toast, copyToClipboard, insecureContextMessage } from './ui.js';

const PEER_PREFIX = 'voxtranslate-call-';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries([
    'setupView', 'callView', 'nameInput', 'langSelect', 'startBtn', 'joinBtn', 'codeInput', 'hostingNote',
    'statusText', 'statusSub', 'hangupBtn', 'sharePanel', 'roomCode', 'shareLink', 'copyLinkBtn',
    'transcript', 'emptyHint', 'micBtn', 'micState', 'voiceInfo', 'speechRate',
    'remoteVideo', 'remoteShade', 'callTimer', 'avatarWrap', 'avatarSpacer', 'speakRing', 'listenRing',
    'avatar', 'activity', 'localVideo', 'captionBox', 'captionMain', 'captionSub', 'camBtn', 'ccBtn', 'transcriptToggle',
].map(id => [id, $(id)]));

const call = {
    me: { name: '', lang: 'en-US' },
    other: null,          // { name, lang }
    peer: null,
    conn: null,
    isHost: false,
    code: '',
    micOn: false,
    recognition: null,
    recognizing: false,
    ttsActive: false,
    restartTimer: null,
    quickFailures: 0,
    lastStart: 0,
    incoming: Promise.resolve(),
    speakingSent: false,
    speakingTimer: null,
    msgCounter: 0,
    camOn: false,
    localStream: null,
    outCall: null,        // our outgoing video
    inCall: null,         // their incoming video
    captionsOn: true,
    timerId: null,
    connectedAt: 0,
    captionTimer: null,
};

const langName = (code) => findLanguage(code)?.name || code;
const langFlag = (code) => findLanguage(code)?.flag || '';

function setStatus(text, sub = '') {
    els.statusText.textContent = text;
    els.statusSub.textContent = sub;
}

/* ---------- setup ---------- */

function initSetup() {
    els.langSelect.innerHTML = LANGUAGES.map(l => `<option value="${l.code}">${l.flag} ${l.name}</option>`).join('');
    els.nameInput.value = storageGet(STORAGE_KEYS.callName, '');
    const savedLang = storageGet(STORAGE_KEYS.callLang, '');
    const browserLang = LANGUAGES.find(l => l.short === (navigator.language || '').split('-')[0])?.code;
    els.langSelect.value = findLanguage(savedLang) ? savedLang : (browserLang || 'en-US');

    const room = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (room) {
        els.codeInput.value = room;
        els.joinBtn.focus();
    }

    const host = location.hostname;
    if (!window.isSecureContext) {
        els.hostingNote.textContent = insecureContextMessage();
        els.hostingNote.classList.remove('hidden');
    } else if (location.protocol === 'file:' || host === 'localhost' || host === '127.0.0.1') {
        els.hostingNote.textContent = 'This page is opened as "localhost", so the share link only works on this computer. '
            + 'On another PC in your network, the other person should open http://<this PC\'s IP>:8000/call.html and type the call code. '
            + 'For phones or people outside your network, put this folder on an https website (e.g. Netlify Drop).';
        els.hostingNote.classList.remove('hidden');
    }

    els.startBtn.addEventListener('click', () => { if (readMe()) startHosting(); });
    els.joinBtn.addEventListener('click', () => {
        const code = els.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (code.length < 4) { toast('Enter the call code you were sent.', 'warning'); return; }
        if (readMe()) joinCall(code);
    });
    els.codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') els.joinBtn.click(); });
}

function readMe() {
    if (typeof window.Peer !== 'function') {
        toast('Could not load the calling library. Check your internet connection and reload.', 'error');
        return false;
    }
    call.me.name = els.nameInput.value.trim() || 'Guest';
    call.me.lang = els.langSelect.value;
    storageSet(STORAGE_KEYS.callName, call.me.name);
    storageSet(STORAGE_KEYS.callLang, call.me.lang);
    return true;
}

function showCallView() {
    els.setupView.classList.add('hidden');
    els.callView.classList.remove('hidden');
    updateVoiceInfo();
    refreshIcons();
}

function updateVoiceInfo() {
    els.voiceInfo.textContent = `Their words are read to you with: ${describeVoice(call.me.lang)}`;
}

/* ---------- connection (PeerJS) ---------- */

function makeCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (const n of crypto.getRandomValues(new Uint32Array(6))) s += chars[n % chars.length];
    return s;
}

function startHosting(retries = 3) {
    call.isHost = true;
    call.code = makeCode();
    showCallView();
    setStatus('Starting call…');

    const peer = new Peer(PEER_PREFIX + call.code);
    call.peer = peer;

    peer.on('open', () => {
        const url = new URL(location.href);
        url.search = `?room=${call.code}`;
        url.hash = '';
        els.roomCode.textContent = call.code;
        els.shareLink.value = url.toString();
        els.sharePanel.classList.remove('hidden');
        setStatus('Waiting for the other person…', `Code ${call.code}`);
    });

    peer.on('call', onIncomingMediaCall);
    peer.on('connection', (conn) => {
        if (call.conn && call.conn.open) {
            conn.on('open', () => { conn.send({ type: 'busy' }); setTimeout(() => conn.close(), 500); });
            return;
        }
        attachConnection(conn);
    });

    peer.on('error', (err) => {
        if (err.type === 'unavailable-id' && retries > 0) {
            peer.destroy();
            startHosting(retries - 1);
            return;
        }
        handlePeerError(err);
    });

    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
}

function joinCall(code) {
    call.isHost = false;
    call.code = code;
    showCallView();
    setStatus('Joining call…', `Code ${code}`);

    const peer = new Peer();
    call.peer = peer;
    peer.on('open', () => attachConnection(peer.connect(PEER_PREFIX + code, { reliable: true })));
    peer.on('call', onIncomingMediaCall);
    peer.on('error', handlePeerError);
    peer.on('disconnected', () => { if (!peer.destroyed) peer.reconnect(); });
}

function handlePeerError(err) {
    console.warn('Peer error:', err.type, err);
    const messages = {
        'peer-unavailable': 'No call found with that code. Check the code, or ask the other person to start the call first.',
        'network': 'Lost connection to the call server. Check your internet.',
        'server-error': 'The call server is not responding. Try again in a moment.',
        'browser-incompatible': 'This browser cannot make calls. Use Chrome, Edge or Safari.',
        'webrtc': 'The direct connection failed (often a strict company or school network). Try another network or mobile data.',
    };
    const msg = messages[err.type] || `Call error: ${err.type || err.message}`;
    toast(msg, 'error');
    if (!call.conn?.open) setStatus('Not connected', msg);
}

function attachConnection(conn) {
    call.conn = conn;
    conn.on('open', () => conn.send({ type: 'hello', name: call.me.name, lang: call.me.lang }));
    conn.on('data', handleMessage);
    conn.on('close', onPeerLeft);
    conn.on('error', (e) => console.warn('Connection error:', e));
}

function send(obj) {
    if (call.conn?.open) call.conn.send(obj);
}

function onConnected() {
    const o = call.other;
    setStatus(o.name, `${langFlag(o.lang)} ${langName(o.lang)} → ${langFlag(call.me.lang)} ${langName(call.me.lang)}`);
    els.avatar.textContent = (o.name.trim()[0] || '?').toUpperCase();
    els.sharePanel.classList.add('hidden');
    startTimer();
    els.camBtn.disabled = false;
    if (call.camOn) startOutgoingVideo();
    els.micBtn.disabled = false;
    addSystemLine(`${o.name} joined. They speak ${langName(o.lang)}.`);
    toast(`Connected to ${o.name}`, 'success');
    if (!call.micOn) setMic(true);
}

function onPeerLeft() {
    if (!call.other) return;
    const name = call.other.name;
    call.other = null;
    call.conn = null;
    setMic(false);
    stopTts();
    stopTimer();
    closeIncomingVideo();
    call.outCall?.close();
    call.outCall = null;
    els.camBtn.disabled = !call.isHost;
    setActivity('');
    setCaption('', '');
    els.avatar.textContent = '?';
    els.micBtn.disabled = true;
    addSystemLine(`${name} left the call.`);
    if (call.isHost && call.peer && !call.peer.destroyed) {
        setStatus('Waiting for the other person…', `Code ${call.code}`);
        els.sharePanel.classList.remove('hidden');
    } else {
        setStatus('Call ended', 'Reload the link to join again.');
    }
}

function hangUp() {
    send({ type: 'bye' });
    setMic(false);
    stopTts();
    stopCamera();
    setTimeout(() => {
        call.conn?.close();
        call.peer?.destroy();
        location.href = location.pathname; // back to setup, without ?room=
    }, 150);
}

/* ---------- messages ---------- */

function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
        case 'hello':
            call.other = { name: String(msg.name || 'Guest').slice(0, 30), lang: findLanguage(msg.lang) ? msg.lang : 'en-US' };
            onConnected();
            break;
        case 'busy':
            toast('That call already has two people in it.', 'error');
            setStatus('Call is full');
            break;
        case 'speaking':
            if (call.other) setActivity(msg.on ? `${call.other.name} is talking…` : '');
            break;
        case 'cam':
            if (!msg.on) closeIncomingVideo();
            break;
        case 'msg':
            // Translate + speak strictly in arrival order.
            call.incoming = call.incoming.then(() => receiveSpeech(msg)).catch(e => console.warn(e));
            break;
        case 'heard':
            showHeard(String(msg.id || ''), String(msg.text || ''));
            break;
        case 'bye':
            call.conn?.close();
            onPeerLeft();
            break;
    }
}

async function receiveSpeech(msg) {
    const original = String(msg.text || '').slice(0, 2000);
    if (!original || !call.other) return;
    const fromLang = findLanguage(msg.lang) ? msg.lang : call.other.lang;
    const bubble = addBubble({ mine: false, main: '…translating', sub: original });
    setActivity('Translating…');

    let translated;
    try {
        translated = await translate(original, fromLang, call.me.lang);
    } catch (e) {
        console.warn('Translation failed', e);
        bubble.main.textContent = original;
        bubble.sub.textContent = 'Could not translate – showing original';
        setActivity('');
        setCaption(original, 'Could not translate');
        return;
    }
    bubble.main.textContent = translated;
    send({ type: 'heard', id: msg.id, text: translated });
    setCaption(translated, `${call.other?.name || 'They'}: “${original}”`);
    await speakAndWait(translated, call.me.lang);
    setActivity('');
}

function speakAndWait(text, lang) {
    return new Promise((resolve) => {
        pauseRecognitionForTts();
        speak(text, lang, {
            rate: parseFloat(els.speechRate.value) || 1,
            onStart: () => { els.speakRing.classList.remove('hidden'); setActivity(`🔊 ${call.other?.name || 'They'} (translated)`); },
            onEnd: () => { els.speakRing.classList.add('hidden'); resumeRecognitionAfterTts(); resolve(); },
        });
        // Safety net: never block the queue forever if a voice never reports its end.
        setTimeout(resolve, 30000 + text.length * 150);
    });
}

function sendSpeech(text) {
    text = text.trim();
    if (!text || !call.conn?.open) return;
    const id = `${Date.now()}-${++call.msgCounter}`;
    send({ type: 'msg', id, text, lang: call.me.lang });
    const bubble = addBubble({ mine: true, main: text, sub: `${call.other?.name || 'They'} hears: …` });
    bubble.el.dataset.msgId = id;
    setCaption('', `You: “${text}”`);
}

function showHeard(id, text) {
    const el = els.transcript.querySelector(`[data-msg-id="${CSS.escape(id)}"]`);
    if (el) el.querySelector('[data-sub]').textContent = `${call.other?.name || 'They'} heard: ${text}`;
}

/* ---------- transcript ---------- */

function addBubble({ mine, main, sub }) {
    els.emptyHint?.remove();
    const el = document.createElement('div');
    el.className = `flex ${mine ? 'justify-end' : 'justify-start'}`;
    el.innerHTML = `
        <div class="max-w-[85%] rounded-2xl px-4 py-2.5 ${mine ? 'bg-indigo-600 text-white rounded-br-md' : 'bg-slate-100 dark:bg-slate-800 rounded-bl-md'}">
            <p data-who class="text-[11px] font-semibold opacity-70 mb-0.5"></p>
            <p data-main class="text-[15px] leading-snug"></p>
            <p data-sub class="text-xs mt-1 ${mine ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'}"></p>
        </div>`;
    el.querySelector('[data-who]').textContent = mine ? 'You' : (call.other?.name || 'Them');
    const mainEl = el.querySelector('[data-main]');
    const subEl = el.querySelector('[data-sub]');
    mainEl.textContent = main;
    subEl.textContent = sub;
    els.transcript.appendChild(el);
    els.transcript.scrollTop = els.transcript.scrollHeight;
    return { el, main: mainEl, sub: subEl };
}

function addSystemLine(text) {
    els.emptyHint?.remove();
    const p = document.createElement('p');
    p.className = 'text-xs text-center text-slate-400';
    p.textContent = text;
    els.transcript.appendChild(p);
    els.transcript.scrollTop = els.transcript.scrollHeight;
}

/* ---------- speech recognition (hands-free) ---------- */

function initRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return null;
    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;

    r.onstart = () => { call.recognizing = true; call.lastStart = Date.now(); updateMicUI(); };

    r.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            if (res.isFinal) sendSpeech(res[0].transcript);
            else interim += res[0].transcript;
        }
        if (interim.trim()) setCaption('', `You: ${interim}…`, true);
        setSpeakingSignal(!!interim.trim());
        if (event.results[event.results.length - 1]?.isFinal) call.quickFailures = 0;
    };

    r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return;
        console.warn('Recognition error:', e.error);
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
            toast(window.isSecureContext
                ? 'Microphone or speech-to-text is blocked. Allow the mic in the address bar, and use Chrome, Edge or Safari.'
                : 'The mic only works on https or localhost pages (see the note on the start screen).', 'error');
            setMic(false);
        } else if (e.error === 'audio-capture') {
            toast('No microphone found.', 'error');
            setMic(false);
        } else if (e.error === 'network') {
            toast('Speech-to-text lost its connection. Retrying…', 'warning');
        }
    };

    r.onend = () => {
        call.recognizing = false;
        setSpeakingSignal(false);
        updateMicUI();
        // Browsers end recognition after silence or ~1 minute; keep it running while the mic is on.
        if (call.micOn && !call.ttsActive) scheduleRestart();
    };
    return r;
}

function scheduleRestart() {
    clearTimeout(call.restartTimer);
    // Back off if recognition keeps dying immediately (e.g. no speech service).
    call.quickFailures = Date.now() - call.lastStart < 1000 ? call.quickFailures + 1 : 0;
    if (call.quickFailures > 5) {
        toast('Speech-to-text keeps stopping. Turn the mic off and on again.', 'warning');
        setMic(false);
        return;
    }
    call.restartTimer = setTimeout(startRecognition, 250 * (call.quickFailures + 1));
}

function startRecognition() {
    if (!call.recognition || call.recognizing || !call.micOn || call.ttsActive) return;
    try {
        call.recognition.lang = call.me.lang;
        call.recognition.start();
    } catch (e) {
        if (e.name !== 'InvalidStateError') console.warn('Could not start recognition', e);
    }
}

function stopRecognition() {
    clearTimeout(call.restartTimer);
    if (call.recognition && call.recognizing) {
        try { call.recognition.stop(); } catch { /* already stopped */ }
    }
}

function pauseRecognitionForTts() {
    call.ttsActive = true;
    stopRecognition();
    updateMicUI();
}

function resumeRecognitionAfterTts() {
    call.ttsActive = false;
    updateMicUI();
    if (call.micOn) setTimeout(startRecognition, 300); // let the speaker's tail fade out
}

function setMic(on) {
    if (on && !call.recognition) {
        toast('Speech-to-text is not available in this browser. Use Chrome, Edge or Safari.', 'warning');
        on = false;
    }
    call.micOn = on;
    call.quickFailures = 0;
    if (on) startRecognition(); else stopRecognition();
    updateMicUI();
}

function setSpeakingSignal(on) {
    clearTimeout(call.speakingTimer);
    if (on && !call.speakingSent) { call.speakingSent = true; send({ type: 'speaking', on: true }); }
    if (on) call.speakingTimer = setTimeout(() => setSpeakingSignal(false), 4000);
    if (!on && call.speakingSent) { call.speakingSent = false; send({ type: 'speaking', on: false }); }
}

function updateMicUI() {
    const b = els.micBtn;
    const live = call.micOn && call.recognizing;
    b.classList.toggle('bg-white/15', call.micOn);
    b.classList.toggle('bg-white', !call.micOn);
    b.classList.toggle('text-slate-900', !call.micOn);
    b.innerHTML = `<i data-lucide="${call.micOn ? 'mic' : 'mic-off'}" class="w-6 h-6"></i>`;
    els.listenRing.classList.toggle('hidden', !live);
    els.micState.textContent = !call.micOn ? 'Muted' : call.ttsActive ? 'Paused' : live ? 'Listening' : 'Mic';
    refreshIcons();
}

/* ---------- call screen helpers ---------- */

function setActivity(text) { els.activity.textContent = text; }

/** main: big subtitle line ('' keeps the current one); sub: small line under it. */
function setCaption(main, sub, transient = false) {
    clearTimeout(call.captionTimer);
    if (main !== '') els.captionMain.textContent = main;
    if (sub !== undefined) els.captionSub.textContent = sub;
    if (!main && !transient && sub === '') els.captionMain.textContent = '';
    els.captionBox.classList.toggle('invisible', !call.captionsOn);
    // Clear old subtitles after a while, like a real caption track.
    call.captionTimer = setTimeout(() => { els.captionMain.textContent = ''; els.captionSub.textContent = ''; }, 12000);
}

function startTimer() {
    stopTimer();
    call.connectedAt = Date.now();
    const tick = () => {
        const secs = Math.floor((Date.now() - call.connectedAt) / 1000);
        els.callTimer.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    };
    tick();
    call.timerId = setInterval(tick, 1000);
}

function stopTimer() {
    clearInterval(call.timerId);
    call.timerId = null;
    els.callTimer.textContent = '';
}

/* ---------- camera (video only; voices are the translated speech) ---------- */

async function toggleCamera() {
    if (call.camOn) { stopCamera(); return; }
    try {
        call.localStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
    } catch (e) {
        console.warn('Camera error', e);
        toast(window.isSecureContext
            ? 'Could not turn on the camera. Allow camera access in the address bar.'
            : 'The camera only works on https or localhost pages.', 'error');
        return;
    }
    call.camOn = true;
    els.localVideo.srcObject = call.localStream;
    els.localVideo.classList.remove('hidden');
    updateCamUI();
    startOutgoingVideo();
}

function startOutgoingVideo() {
    if (!call.localStream || !call.conn?.open || !call.peer) return;
    call.outCall?.close();
    call.outCall = call.peer.call(call.conn.peer, call.localStream, { metadata: { kind: 'video' } });
}

function stopCamera() {
    const wasOn = call.camOn;
    call.camOn = false;
    call.outCall?.close();
    call.outCall = null;
    call.localStream?.getTracks().forEach(t => t.stop());
    call.localStream = null;
    els.localVideo.srcObject = null;
    els.localVideo.classList.add('hidden');
    if (wasOn) send({ type: 'cam', on: false });
    updateCamUI();
}

function updateCamUI() {
    const b = els.camBtn;
    b.classList.toggle('bg-white', call.camOn);
    b.classList.toggle('text-slate-900', call.camOn);
    b.classList.toggle('bg-white/15', !call.camOn);
    b.innerHTML = `<i data-lucide="${call.camOn ? 'video' : 'video-off'}" class="w-6 h-6"></i>`;
    refreshIcons();
}

function onIncomingMediaCall(mediaCall) {
    // Only accept video from the person we're talking to.
    if (!call.conn || mediaCall.peer !== call.conn.peer) { mediaCall.close(); return; }
    call.inCall?.close();
    call.inCall = mediaCall;
    mediaCall.answer(); // receive only
    mediaCall.on('stream', (stream) => {
        els.remoteVideo.srcObject = stream;
        els.remoteVideo.classList.remove('hidden');
        els.remoteShade.classList.remove('hidden');
        els.avatarWrap.classList.add('hidden');
        els.avatarSpacer.classList.remove('hidden');
        els.remoteVideo.play?.().catch(() => {});
    });
    mediaCall.on('close', () => { if (call.inCall === mediaCall) closeIncomingVideo(); });
}

function closeIncomingVideo() {
    call.inCall?.close();
    call.inCall = null;
    els.remoteVideo.srcObject = null;
    els.remoteVideo.classList.add('hidden');
    els.remoteShade.classList.add('hidden');
    els.avatarWrap.classList.remove('hidden');
    els.avatarSpacer.classList.add('hidden');
}

/* ---------- wiring ---------- */

function init() {
    initSetup();
    initVoices(() => { if (!els.callView.classList.contains('hidden')) updateVoiceInfo(); });
    call.recognition = initRecognition();

    els.micBtn.addEventListener('click', () => setMic(!call.micOn));
    els.camBtn.addEventListener('click', toggleCamera);
    els.ccBtn.addEventListener('click', () => {
        call.captionsOn = !call.captionsOn;
        els.captionBox.classList.toggle('invisible', !call.captionsOn);
        els.ccBtn.classList.toggle('bg-white', call.captionsOn);
        els.ccBtn.classList.toggle('text-slate-900', call.captionsOn);
        els.ccBtn.classList.toggle('bg-white/15', !call.captionsOn);
    });
    els.transcriptToggle.addEventListener('click', () => {
        const hidden = els.transcript.classList.toggle('hidden');
        els.transcriptToggle.textContent = hidden ? 'Show transcript' : 'Hide transcript';
        if (!hidden) els.transcript.scrollTop = els.transcript.scrollHeight;
    });
    els.hangupBtn.addEventListener('click', hangUp);
    els.copyLinkBtn.addEventListener('click', () => copyToClipboard(els.shareLink.value, 'Link copied'));
    window.addEventListener('beforeunload', () => send({ type: 'bye' }));
    refreshIcons();
}

init();
