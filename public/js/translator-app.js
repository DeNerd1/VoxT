/**
 * Translator page: speak (or type) → transcribe → translate → read aloud.
 */
import {
    LANGUAGES, SAMPLE_PHRASES, STORAGE_KEYS, HISTORY_LIMIT, SILENCE_TIMEOUT_MS,
    DEFAULT_SOURCE_LANG, DEFAULT_TARGET_LANG, findLanguage,
} from './config.js';
import { storageGet, storageSet, storageRemove, storageGetJson, storageSetJson } from './storage.js';
import { translate } from './translation-engines.js';
import { initVoices, describeVoice, speak, stopTts, isTtsSupported } from './tts-core.js';
import { refreshIcons, escapeHtml, showToast, copyToClipboard, setVisible, insecureContextMessage } from './ui.js';
import { api, getMe } from './api.js';
import { mountNav } from './nav.js';

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries([
    'sourceLang', 'targetLang', 'swapLangBtn', 'sourceFlag', 'targetFlag', 'sourceLangTitle', 'targetLangTitle',
    'micDiagnostic', 'micDiagnosticTitle', 'micDiagnosticText', 'listeningPill', 'micLevelMeter',
    'sourceText', 'interimBox', 'interimText', 'micBtn', 'micPulseRing', 'micBtnLabel', 'translateBtn',
    'sampleBtn', 'clearBtn', 'translatingLoader', 'speakingIndicator', 'targetText', 'speakBtn', 'stopSpeakBtn',
    'copyBtn', 'autoSpeakToggle', 'autoSpeakLabel', 'voiceInfoLabel', 'speechRate', 'historyList', 'historyEmpty',
    'clearHistoryBtn', 'apiKeyBtn', 'apiKeyLabel', 'engineLabel', 'apiKeyDialog', 'apiKeyInput',
].map(id => [id, $(id)]));

const TARGET_PLACEHOLDER_HTML = '<span class="text-slate-400 dark:text-slate-500 select-none">Translation will appear here and be read aloud automatically…</span>';

const state = {
    sourceLang: DEFAULT_SOURCE_LANG,
    targetLang: DEFAULT_TARGET_LANG,
    autoSpeak: true,
    translatedText: '',
    translateSeq: 0,
    recognition: null,
    isListening: false,
    isStarting: false,
    finalTranscript: '',
    latestInterim: '',
    silenceTimer: null,
    speakToken: null,
    history: [],
    me: null,
};

/* ---------- pipeline indicator ---------- */

function setStep(n) {
    document.querySelectorAll('.pipeline-step').forEach(el => {
        el.classList.toggle('active', Number(el.dataset.step) === n);
    });
}

/* ---------- languages ---------- */

function initLanguages() {
    const options = LANGUAGES.map(l => `<option value="${l.code}">${l.flag} ${l.name}</option>`).join('');
    els.sourceLang.innerHTML = options;
    els.targetLang.innerHTML = options;
    const savedSrc = storageGet(STORAGE_KEYS.sourceLang, '');
    const savedTgt = storageGet(STORAGE_KEYS.targetLang, '');
    if (findLanguage(savedSrc)) state.sourceLang = savedSrc;
    if (findLanguage(savedTgt)) state.targetLang = savedTgt;
    els.sourceLang.value = state.sourceLang;
    els.targetLang.value = state.targetLang;
    updateLanguageUI();

    els.sourceLang.addEventListener('change', () => {
        state.sourceLang = els.sourceLang.value;
        abortListening();
        updateLanguageUI();
    });
    els.targetLang.addEventListener('change', () => {
        state.targetLang = els.targetLang.value;
        updateLanguageUI();
        if (els.sourceText.value.trim()) runTranslation();
    });
    els.swapLangBtn.addEventListener('click', () => {
        abortListening();
        stopSpeaking();
        [state.sourceLang, state.targetLang] = [state.targetLang, state.sourceLang];
        els.sourceLang.value = state.sourceLang;
        els.targetLang.value = state.targetLang;
        if (state.translatedText) {
            els.sourceText.value = state.translatedText;
            resetTarget();
        }
        updateLanguageUI();
    });
}

function updateLanguageUI() {
    const src = findLanguage(state.sourceLang);
    const tgt = findLanguage(state.targetLang);
    els.sourceFlag.textContent = src.flag;
    els.sourceLangTitle.textContent = src.name;
    els.targetFlag.textContent = tgt.flag;
    els.targetLangTitle.textContent = tgt.name;
    els.sourceText.dir = src.rtl ? 'rtl' : 'ltr';
    els.targetText.dir = tgt.rtl ? 'rtl' : 'ltr';
    storageSet(STORAGE_KEYS.sourceLang, state.sourceLang);
    storageSet(STORAGE_KEYS.targetLang, state.targetLang);
    updateVoiceInfo();
}

function updateVoiceInfo() {
    els.voiceInfoLabel.textContent = isTtsSupported()
        ? `Voice: ${describeVoice(state.targetLang)}`
        : 'Voice reader: not supported in this browser';
}

/* ---------- translation ---------- */

async function runTranslation(text = els.sourceText.value) {
    const clean = text.trim();
    if (!clean) {
        showToast('Please speak or enter some text to translate.', 'info');
        return;
    }
    const seq = ++state.translateSeq; // newest request always wins
    const from = state.sourceLang;
    const to = state.targetLang;

    setVisible(els.translatingLoader, true, 'inline-flex');
    setStep(3);
    try {
        const translated = await translate(clean, from, to);
        if (seq !== state.translateSeq) return;
        showTranslation(clean, translated, from, to);
    } catch (err) {
        if (seq !== state.translateSeq) return;
        console.error('Translation failed:', err);
        showToast('Translation failed. Check your internet connection and try again.', 'error');
        setStep(0);
    } finally {
        if (seq === state.translateSeq) setVisible(els.translatingLoader, false, 'inline-flex');
    }
}

function showTranslation(original, translated, from, to) {
    state.translatedText = translated;
    els.targetText.textContent = translated;
    els.speakBtn.disabled = !isTtsSupported();
    els.copyBtn.disabled = false;
    addHistory({ original, translated, from, to, at: Date.now() });
    if (state.autoSpeak) speakTranslation();
    else setStep(0);
}

function resetTarget() {
    state.translatedText = '';
    els.targetText.innerHTML = TARGET_PLACEHOLDER_HTML;
    els.speakBtn.disabled = true;
    els.copyBtn.disabled = true;
}

/* ---------- speaking ---------- */

function speakTranslation(text = state.translatedText, lang = state.targetLang) {
    if (!text) return;
    const token = {};
    state.speakToken = token;
    const isCurrent = () => state.speakToken === token;
    speak(text, lang, {
        rate: parseFloat(els.speechRate.value) || 1,
        onStart: () => {
            if (!isCurrent()) return;
            setStep(4);
            setVisible(els.speakingIndicator, true, 'inline-flex');
            setVisible(els.stopSpeakBtn, true, 'inline-flex');
        },
        onEnd: () => { if (isCurrent()) resetSpeakingUI(); },
    });
}

function stopSpeaking() {
    state.speakToken = null;
    stopTts();
    resetSpeakingUI();
}

function resetSpeakingUI() {
    state.speakToken = null;
    setVisible(els.speakingIndicator, false, 'inline-flex');
    setVisible(els.stopSpeakBtn, false, 'inline-flex');
    setStep(0);
}

function setAutoSpeak(on) {
    state.autoSpeak = on;
    els.autoSpeakToggle.setAttribute('aria-checked', String(on));
    els.autoSpeakLabel.textContent = on ? 'ON' : 'OFF';
    const onCls = ['bg-indigo-50', 'dark:bg-indigo-950/60', 'text-indigo-700', 'dark:text-indigo-300', 'border-indigo-200', 'dark:border-indigo-800/70'];
    const offCls = ['bg-slate-100', 'dark:bg-slate-800', 'text-slate-500', 'dark:text-slate-400', 'border-slate-200', 'dark:border-slate-700'];
    onCls.forEach(c => els.autoSpeakToggle.classList.toggle(c, on));
    offCls.forEach(c => els.autoSpeakToggle.classList.toggle(c, !on));
    if (!on) stopSpeaking();
}

/* ---------- speech recognition ---------- */

function showMicDiagnostic(title, text) {
    els.micDiagnosticTitle.textContent = title;
    els.micDiagnosticText.textContent = text;
    els.micDiagnostic.classList.remove('hidden');
}
const hideMicDiagnostic = () => els.micDiagnostic.classList.add('hidden');

function initRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
        els.micBtn.disabled = true;
        els.micBtn.classList.add('opacity-50', 'cursor-not-allowed');
        els.micBtnLabel.textContent = 'Mic unsupported';
        showMicDiagnostic('Speech recognition is not supported in this browser',
            'Use Chrome, Edge or Safari for voice input. You can still type text or use a sample phrase.');
        return;
    }
    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;

    const resetSilence = () => {
        clearTimeout(state.silenceTimer);
        state.silenceTimer = setTimeout(() => {
            if (state.isListening && currentTranscript()) { try { r.stop(); } catch { /* stopped */ } }
        }, SILENCE_TIMEOUT_MS);
    };

    r.onstart = () => {
        state.isStarting = false;
        state.isListening = true;
        state.finalTranscript = '';
        state.latestInterim = '';
        hideMicDiagnostic();
        stopSpeaking();
        updateMicUI(true);
        setStep(1);
        startMicMeter();
    };

    r.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const t = event.results[i][0].transcript;
            if (event.results[i].isFinal) {
                const piece = t.trim();
                if (piece) state.finalTranscript += (state.finalTranscript ? ' ' : '') + piece;
            } else {
                interim += t;
            }
        }
        state.latestInterim = interim.trim();
        els.interimBox.classList.toggle('hidden', !state.latestInterim);
        els.interimText.textContent = state.latestInterim;
        const combined = currentTranscript();
        if (combined) {
            els.sourceText.value = combined;
            setStep(2);
            resetSilence();
        }
    };

    r.onerror = (event) => {
        clearTimeout(state.silenceTimer);
        console.warn('SpeechRecognition error:', event.error);
        switch (event.error) {
            case 'not-allowed':
                if (!window.isSecureContext) showMicDiagnostic('Microphone blocked: page is not https', insecureContextMessage());
                else showMicDiagnostic('Microphone permission blocked',
                    'Click the lock icon in the address bar, set Microphone to Allow, then reload. Also check that Windows privacy settings allow the browser to use the mic.');
                break;
            case 'service-not-allowed':
                showMicDiagnostic('Speech service not available',
                    'Your browser refused to run speech-to-text. Use Google Chrome or Microsoft Edge.');
                break;
            case 'audio-capture':
                showMicDiagnostic('No microphone detected', 'Check that a microphone is connected and selected as the default input.');
                break;
            case 'network':
                showMicDiagnostic('Speech service network error', 'Speech-to-text needs an internet connection to the browser\'s speech servers.');
                break;
            case 'no-speech':
                showToast('No speech detected. Speak closer to the mic and try again.', 'warning');
                break;
            case 'aborted':
                break;
            default:
                showToast(`Voice input notice: ${event.error}`, 'warning');
        }
        stopListeningUI();
    };

    r.onend = () => {
        clearTimeout(state.silenceTimer);
        const wasListening = state.isListening || state.isStarting;
        const captured = currentTranscript();
        stopListeningUI();
        state.finalTranscript = '';
        state.latestInterim = '';
        if (wasListening && captured) {
            els.sourceText.value = captured;
            runTranslation(captured);
        }
    };

    state.recognition = r;

    if (!window.isSecureContext) showMicDiagnostic('Microphone blocked: page is not https', insecureContextMessage());
}

const currentTranscript = () => [state.finalTranscript, state.latestInterim].filter(Boolean).join(' ').trim();

/** Must run synchronously inside the click handler (user gesture). */
function toggleListening() {
    const r = state.recognition;
    if (!r) return;
    if (state.isStarting) { abortListening(); return; }
    if (state.isListening) {
        try { r.stop(); } catch { stopListeningUI(); }
        return;
    }
    try {
        state.isStarting = true;
        r.lang = state.sourceLang;
        els.micBtnLabel.textContent = 'Starting mic…';
        r.start();
    } catch (err) {
        console.error('Failed to start SpeechRecognition:', err);
        if (err.name === 'InvalidStateError') { try { r.abort(); } catch { /* ignore */ } }
        else showMicDiagnostic('Could not start microphone', err.message || err.name);
        stopListeningUI();
    }
}

function abortListening() {
    if (!state.recognition || (!state.isListening && !state.isStarting)) return;
    clearTimeout(state.silenceTimer);
    stopListeningUI();
    try { state.recognition.abort(); } catch { /* ignore */ }
}

function updateMicUI(listening) {
    els.micBtn.classList.toggle('bg-indigo-600', !listening);
    els.micBtn.classList.toggle('hover:bg-indigo-700', !listening);
    els.micBtn.classList.toggle('bg-rose-600', listening);
    els.micBtn.classList.toggle('hover:bg-rose-700', listening);
    els.micBtn.setAttribute('aria-pressed', String(listening));
    els.micPulseRing.classList.toggle('hidden', !listening);
    els.micBtnLabel.textContent = listening ? 'Stop Listening' : 'Start Speaking';
    setVisible(els.listeningPill, listening, 'inline-flex');
    if (!listening) els.interimBox.classList.add('hidden');
}

function stopListeningUI() {
    state.isListening = false;
    state.isStarting = false;
    stopMicMeter();
    updateMicUI(false);
}

/* ---------- mic level meter ---------- */

const meter = { session: 0, stream: null, ctx: null, raf: null };

async function startMicMeter() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AudioCtx) return;
    const session = ++meter.session;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { return; }
    if (session !== meter.session || !state.isListening) { stream.getTracks().forEach(t => t.stop()); return; }

    meter.stream = stream;
    meter.ctx = new AudioCtx();
    const analyser = meter.ctx.createAnalyser();
    analyser.fftSize = 64;
    meter.ctx.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const bars = els.micLevelMeter.querySelectorAll('[data-bar]');
    const weights = [0.6, 1.0, 1.3, 0.9, 0.5];
    setVisible(els.micLevelMeter, true, 'inline-flex');

    const render = () => {
        if (session !== meter.session) return;
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < 12; i++) sum += data[i];
        const avg = sum / 12;
        bars.forEach((bar, i) => { bar.style.height = `${Math.max(4, Math.min(18, Math.round((avg / 140) * 18 * weights[i])))}px`; });
        meter.raf = requestAnimationFrame(render);
    };
    render();
}

function stopMicMeter() {
    meter.session++;
    if (meter.raf) cancelAnimationFrame(meter.raf);
    meter.raf = null;
    meter.stream?.getTracks().forEach(t => t.stop());
    meter.stream = null;
    if (meter.ctx && meter.ctx.state !== 'closed') meter.ctx.close().catch(() => {});
    meter.ctx = null;
    setVisible(els.micLevelMeter, false, 'inline-flex');
}

/* ---------- history ---------- */

function addHistory(item) {
    state.history = [item, ...state.history].slice(0, HISTORY_LIMIT);
    storageSetJson(STORAGE_KEYS.history, state.history);
    renderHistory();
}

function renderHistory() {
    els.historyEmpty.classList.toggle('hidden', state.history.length > 0);
    els.historyList.innerHTML = state.history.map((h, i) => {
        const from = findLanguage(h.from), to = findLanguage(h.to);
        if (!from || !to) return '';
        return `
        <li class="group rounded-xl border border-slate-200 dark:border-slate-800 p-3 text-sm flex items-start gap-3">
            <div class="flex-1 min-w-0">
                <p class="text-slate-500 dark:text-slate-400 text-xs mb-0.5">${from.flag} ${escapeHtml(from.name)} → ${to.flag} ${escapeHtml(to.name)}</p>
                <p class="text-slate-600 dark:text-slate-300">${escapeHtml(h.original)}</p>
                <p class="font-medium mt-0.5">${escapeHtml(h.translated)}</p>
            </div>
            <button type="button" data-replay="${i}" title="Listen" class="shrink-0 w-8 h-8 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 flex items-center justify-center">
                <i data-lucide="volume-2" class="w-4 h-4"></i>
            </button>
        </li>`;
    }).join('');
    refreshIcons();
}

/* ---------- API key ---------- */

function updateEngineLabel() {
    const hasKey = !!storageGet(STORAGE_KEYS.geminiKey, '').trim();
    els.engineLabel.textContent = hasKey ? 'Gemini' : 'Free';
    els.apiKeyLabel.textContent = hasKey ? 'Change key' : 'Add Gemini key';
}

function initApiKey() {
    updateEngineLabel();
    els.apiKeyBtn.addEventListener('click', () => {
        els.apiKeyInput.value = storageGet(STORAGE_KEYS.geminiKey, '');
        if (typeof els.apiKeyDialog.showModal === 'function') els.apiKeyDialog.showModal();
    });
    els.apiKeyDialog.addEventListener('close', () => {
        const action = els.apiKeyDialog.returnValue;
        let key = null;
        if (action === 'save') {
            key = els.apiKeyInput.value.trim();
            if (key) { storageSet(STORAGE_KEYS.geminiKey, key); showToast(state.me ? 'Gemini key saved to your account.' : 'Gemini key saved in this browser.', 'success'); }
            else storageRemove(STORAGE_KEYS.geminiKey);
        } else if (action === 'remove') {
            key = '';
            storageRemove(STORAGE_KEYS.geminiKey);
            showToast('Gemini key removed. Using the free engine.', 'info');
        }
        if (key !== null && state.me) api('PATCH', '/api/me', { geminiKey: key }).catch(e => showToast(e.message, 'error'));
        updateEngineLabel();
    });
}

/* ---------- wiring ---------- */

// Checked before init() saves the defaults, so first visits can use the account language.
const HAD_SAVED_LANGS = !!storageGet(STORAGE_KEYS.sourceLang, '');

/** Logged in: show the account, and use its language and voice speed as defaults. */
async function initAccount() {
    const me = await getMe();
    state.me = me;
    if (!me) return;
    if (!HAD_SAVED_LANGS) {
        state.sourceLang = me.lang;
        if (state.targetLang === me.lang) state.targetLang = me.lang === 'en-US' ? 'sv-SE' : 'en-US';
        els.sourceLang.value = state.sourceLang;
        els.targetLang.value = state.targetLang;
        updateLanguageUI();
    }
    const rates = [...els.speechRate.options].map(o => Number(o.value));
    els.speechRate.value = String(rates.reduce((a, b) => (Math.abs(b - me.speechRate) < Math.abs(a - me.speechRate) ? b : a)));
    updateEngineLabel();
}

function init() {
    mountNav('translator');
    initLanguages();
    initRecognition();
    initApiKey();
    initVoices(updateVoiceInfo);
    if (!isTtsSupported()) els.speakBtn.disabled = true;
    initAccount();

    state.history = storageGetJson(STORAGE_KEYS.history, []);
    if (!Array.isArray(state.history)) state.history = [];
    renderHistory();

    els.micBtn.addEventListener('click', toggleListening);
    els.translateBtn.addEventListener('click', () => runTranslation());
    els.sourceText.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); runTranslation(); }
    });
    els.sampleBtn.addEventListener('click', () => {
        abortListening();
        const sample = SAMPLE_PHRASES[state.sourceLang] || SAMPLE_PHRASES['en-US'];
        els.sourceText.value = sample;
        runTranslation(sample);
    });
    els.clearBtn.addEventListener('click', () => {
        abortListening();
        stopSpeaking();
        state.translateSeq++;
        els.sourceText.value = '';
        resetTarget();
        setVisible(els.translatingLoader, false, 'inline-flex');
    });
    els.speakBtn.addEventListener('click', () => speakTranslation());
    els.stopSpeakBtn.addEventListener('click', stopSpeaking);
    els.copyBtn.addEventListener('click', () => { if (state.translatedText) copyToClipboard(state.translatedText); });
    els.autoSpeakToggle.addEventListener('click', () => setAutoSpeak(!state.autoSpeak));
    els.historyList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-replay]');
        if (!btn) return;
        const h = state.history[Number(btn.dataset.replay)];
        if (h) speakTranslation(h.translated, h.to);
    });
    els.clearHistoryBtn.addEventListener('click', () => {
        state.history = [];
        storageRemove(STORAGE_KEYS.history);
        renderHistory();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') stopSpeaking(); });

    refreshIcons();
}

init();
