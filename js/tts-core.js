/**
 * Page-independent text-to-speech: picks a real voice for the language, and falls back
 * to Google's online voice when none is installed (otherwise browsers read the text with
 * an English voice), then to the default browser voice if the online one is blocked.
 */
import { findLanguage } from './config.js';

const PREFERRED_VOICE = /natural|online|neural|google|premium|enhanced|siri/i;
const CLOUD_TTS_MAX_CHARS = 190; // Google's TTS endpoint accepts ~200 chars per request

const hasNative = () => 'speechSynthesis' in window;
export const isTtsSupported = () => hasNative() || typeof Audio !== 'undefined';

let voices = [];
let current = null; // { token, audio }

export function initVoices(onChange) {
    if (!hasNative()) { onChange?.(); return; }
    const load = () => { voices = window.speechSynthesis.getVoices(); onChange?.(); };
    load();
    window.speechSynthesis.addEventListener?.('voiceschanged', load);
}

/** Best installed voice whose language matches, or null. */
export function getBestVoiceForLang(langCode) {
    if (!hasNative()) return null;
    if (!voices.length) voices = window.speechSynthesis.getVoices();
    const target = langCode.toLowerCase().replace('_', '-');
    const shortCode = target.split('-')[0];
    const norm = (v) => (v.lang || '').toLowerCase().replace('_', '-');
    const pick = (list) => list.find(v => PREFERRED_VOICE.test(v.name)) || list[0] || null;
    return pick(voices.filter(v => norm(v) === target))
        || pick(voices.filter(v => norm(v).split('-')[0] === shortCode));
}

export function describeVoice(langCode) {
    const v = getBestVoiceForLang(langCode);
    return v ? `${v.name} (${v.lang})` : `Google online (${langCode}) – no local voice installed`;
}

/**
 * Speak text. onStart/onEnd fire at most once each for this call; onEnd fires on
 * finish, error, or when a later speak()/stopTts() replaces it.
 */
export function speak(text, langCode, { rate = 1, onStart, onEnd } = {}) {
    stopTts();
    if (!text) { onEnd?.(); return; }

    const token = { started: false, ended: false };
    current = { token, audio: null };
    const isCurrent = () => current?.token === token;
    token.start = () => { if (!token.started && !token.ended) { token.started = true; onStart?.(); } };
    token.end = () => { if (!token.ended) { token.ended = true; onEnd?.(); } };

    const voice = getBestVoiceForLang(langCode);
    if (voice) {
        speakNative(text, langCode, voice, rate, token, isCurrent);
    } else {
        speakCloud(text, langCode, rate, token, isCurrent, () => {
            if (!isCurrent()) return;
            console.warn('Online voice unavailable; using default browser voice for', langCode);
            if (hasNative()) speakNative(text, langCode, null, rate, token, isCurrent);
            else { current = null; token.end(); }
        });
    }
}

export function stopTts() {
    if (hasNative()) window.speechSynthesis.cancel();
    if (current) {
        const { token, audio } = current;
        current = null;
        if (audio) { audio.onended = null; audio.onerror = null; audio.pause(); }
        token.end?.();
    }
}

function speakNative(text, langCode, voice, rate, token, isCurrent) {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voice?.lang || langCode;
    if (voice) u.voice = voice;
    u.rate = rate;
    u.onstart = () => { if (isCurrent()) token.start(); };
    u.onend = () => { if (isCurrent()) { current = null; token.end(); } };
    u.onerror = (e) => {
        if (e.error !== 'interrupted' && e.error !== 'canceled') console.warn('SpeechSynthesis error:', e.error);
        if (isCurrent()) { current = null; token.end(); }
    };
    token.utterance = u; // strong reference: Chrome can GC it and drop onend
    window.speechSynthesis.speak(u);
}

function splitForCloud(text) {
    const chunks = [];
    const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [text];
    let cur = '';
    for (const s of sentences) {
        if ((cur + s).length <= CLOUD_TTS_MAX_CHARS) { cur += s; continue; }
        if (cur) chunks.push(cur.trim());
        cur = '';
        if (s.length <= CLOUD_TTS_MAX_CHARS) { cur = s; continue; }
        for (const word of s.split(' ')) {
            if ((cur + ' ' + word).length > CLOUD_TTS_MAX_CHARS && cur) { chunks.push(cur.trim()); cur = ''; }
            cur += (cur ? ' ' : '') + word.slice(0, CLOUD_TTS_MAX_CHARS);
        }
    }
    if (cur.trim()) chunks.push(cur.trim());
    return chunks;
}

function speakCloud(text, langCode, rate, token, isCurrent, onFail) {
    const tl = findLanguage(langCode)?.short || langCode.split('-')[0];
    const chunks = splitForCloud(text);
    let i = 0;

    const playNext = () => {
        if (!isCurrent()) return;
        if (i >= chunks.length) { current = null; token.end(); return; }
        const q = chunks[i++];
        const audio = new Audio(`https://translate.google.com/translate_tts?client=tw-ob&ie=UTF-8&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(q)}`);
        audio.playbackRate = rate;
        current.audio = audio;
        audio.onplaying = () => token.start();
        audio.onended = playNext;
        const fail = (err) => {
            if (!isCurrent() || current.audio !== audio) return;
            console.warn('Cloud TTS failed for', tl, err);
            audio.onerror = null;
            current.audio = null;
            if (token.started) { current = null; token.end(); } else { onFail(); }
        };
        audio.onerror = fail;
        audio.play().catch(fail);
    };
    playNext();
}
