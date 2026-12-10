/** Ringtone (incoming) and ringback (outgoing) generated with Web Audio — no sound files needed. */

let ctx = null;

function audio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!ctx) ctx = new AC();
    return ctx;
}

/** Browsers start audio "suspended" until the user clicks; call this from any click. */
export function unlockAudio() {
    const c = audio();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
}

export const audioLocked = () => !ctx || ctx.state !== 'running';

let loop = null;

function beep(c, freqs, start, dur, gainValue) {
    const gain = c.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(gainValue, start + 0.02);
    gain.gain.setValueAtTime(gainValue, start + dur - 0.03);
    gain.gain.linearRampToValueAtTime(0, start + dur);
    gain.connect(c.destination);
    for (const f of freqs) {
        const osc = c.createOscillator();
        osc.frequency.value = f;
        osc.connect(gain);
        osc.start(start);
        osc.stop(start + dur);
    }
}

function play(pattern, period) {
    stopTone();
    const c = audio();
    if (!c) return;
    unlockAudio();
    const run = () => { const t = c.currentTime + 0.05; pattern(c, t); };
    run();
    loop = setInterval(run, period);
}

/** Incoming call: two short double-tone bursts every 2.5 s. */
export function startRingtone() {
    play((c, t) => {
        beep(c, [880, 660], t, 0.35, 0.12);
        beep(c, [880, 660], t + 0.5, 0.35, 0.12);
    }, 2500);
}

/** Outgoing call: European ringback, 425 Hz, 1 s on / 4 s off. */
export function startRingback() {
    play((c, t) => beep(c, [425], t, 1.0, 0.08), 5000);
}

/** Short tone when a call ends. */
export function playHangupTone() {
    stopTone();
    const c = audio();
    if (!c) return;
    const t = c.currentTime + 0.02;
    beep(c, [480], t, 0.18, 0.08);
    beep(c, [380], t + 0.22, 0.25, 0.08);
}

export function stopTone() {
    clearInterval(loop);
    loop = null;
}
