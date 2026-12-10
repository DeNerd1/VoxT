/**
 * Calls page: contacts with online status, ringing, call history, and the call itself.
 *
 * During a call each side turns speech into text in its own language and sends it
 * through the server. The receiver translates it into their language and reads it
 * aloud, then reports the translation back (shown to the speaker and saved in the
 * transcript). Video, if turned on, goes directly between the browsers (WebRTC).
 */
import { findLanguage } from './config.js';
import { api, requireLogin, initials, syncLocalSettings } from './api.js';
import { Realtime } from './realtime.js';
import { translate } from './translation-engines.js';
import { initVoices, describeVoice, speak, stopTts } from './tts-core.js';
import { refreshIcons, escapeHtml, showToast as toast, insecureContextMessage, copyToClipboard } from './ui.js';
import { mountNav, setTabBarHidden, markCallsSeen } from './nav.js';
import { startRingtone, startRingback, stopTone, playHangupTone, unlockAudio, audioLocked } from './tones.js';

const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

const $ = (id) => document.getElementById(id);
const els = Object.fromEntries([
    'contactsPane', 'recentPane', 'connBanner', 'soundBanner', 'hubView', 'myLangLabel', 'addContactBtn', 'incomingRequests', 'incomingList',
    'outgoingRequests', 'outgoingCount', 'outgoingList', 'addDialog', 'inviteBox', 'inviteCode', 'inviteLink',
    'copyInviteBtn', 'shareInviteBtn', 'inviteLocalNote', 'createInviteBtn', 'activeInvitesWrap', 'activeInvites',
    'codeForm', 'codeInput', 'requestForm', 'requestInput', 'contactList', 'contactsEmpty', 'refreshHistoryBtn', 'historyList', 'historyEmpty',
    'callView', 'stage', 'remoteVideo', 'remoteShade', 'statusText', 'statusSub', 'callTimer', 'avatarWrap',
    'speakRing', 'listenRing', 'avatar', 'activity', 'avatarSpacer', 'localVideo', 'captionBox', 'captionMain',
    'captionSub', 'micBtn', 'micState', 'camBtn', 'ccBtn', 'hangupBtn', 'voiceInfo', 'speechRate',
    'transcriptToggle', 'transcript', 'incomingOverlay', 'incomingAvatar', 'incomingName', 'incomingSub',
    'declineBtn', 'acceptBtn', 'historyDialog', 'historyTitle', 'historySub', 'historyClose', 'historyMessages',
    'historyCallBtn', 'myLive', 'remoteAudio', 'voiceBtn', 'voiceState', 'turnTakingToggle',
].map(id => [id, $(id)]));

/* Full duplex by default: both talk freely. "Take turns" pauses your mic while a translation plays. */
const readFlag = (k) => { try { return localStorage.getItem(k) === '1'; } catch { return false; } };
let turnTaking = readFlag('voxt_turn_taking');

const langName = (code) => findLanguage(code)?.name || code;
const langFlag = (code) => findLanguage(code)?.flag || '';

const state = {
    me: null,
    contacts: [],
    requests: { incoming: [], outgoing: [] },
    rt: new Realtime(),
    incoming: null,          // { callId, from }
    titleFlash: null,
};

/** The current call (outgoing ringing or answered), or null. */
let session = null;

/* ============================================================
 * Header, contacts, history
 * ============================================================ */

function renderMe() {
    const me = state.me;
    els.myLangLabel.textContent = `You speak ${langFlag(me.lang)} ${langName(me.lang)} — everything others say is translated into it.`;
    els.speechRate.value = nearestRate(me.speechRate);
}

function nearestRate(rate) {
    const opts = [0.75, 0.9, 1, 1.2, 1.5];
    return String(opts.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a)));
}

function statusOf(c) {
    if (c.busy) return { dot: 'bg-amber-500', label: 'In a call' };
    if (c.online) return { dot: 'bg-emerald-500', label: 'Online' };
    return { dot: 'bg-slate-300 dark:bg-slate-600', label: 'Offline' };
}

function renderContacts() {
    els.contactList.innerHTML = state.contacts.map(c => {
        const s = statusOf(c);
        const canCall = c.online && !c.busy;
        return `
        <li class="py-3 flex items-center gap-3" data-contact="${c.id}">
            <div class="relative shrink-0">
                <div class="w-11 h-11 rounded-full bg-gradient-to-tr from-indigo-500 to-violet-500 text-white flex items-center justify-center font-semibold">${escapeHtml(initials(c.displayName))}</div>
                <span class="absolute bottom-0 right-0 w-3 h-3 rounded-full ring-2 ring-white dark:ring-slate-900 ${s.dot}"></span>
            </div>
            <div class="flex-1 min-w-0">
                <p class="font-medium truncate">${escapeHtml(c.displayName)} <span class="text-xs text-slate-400 font-normal">@${escapeHtml(c.username)}</span></p>
                <p class="text-xs text-slate-500 dark:text-slate-400">${s.label} · ${langFlag(c.lang)} ${escapeHtml(langName(c.lang))}</p>
            </div>
            <button data-call="${c.id}" ${canCall ? '' : 'disabled'} title="${canCall ? 'Call' : s.label}"
                class="shrink-0 w-10 h-10 rounded-full bg-emerald-500 hover:bg-emerald-600 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-400 text-white flex items-center justify-center">
                <i data-lucide="phone" class="w-4 h-4"></i>
            </button>
            <details class="relative shrink-0">
                <summary title="More" class="list-none w-8 h-8 rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center cursor-pointer"><i data-lucide="more-vertical" class="w-4 h-4"></i></summary>
                <div class="absolute right-0 z-20 mt-1 w-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 text-sm">
                    <button data-remove="${c.id}" class="w-full text-left px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-800">Remove contact</button>
                    <button data-block="${c.id}" class="w-full text-left px-3 py-2 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40">Block</button>
                </div>
            </details>
        </li>`;
    }).join('');
    refreshIcons();
}

function applySnapshot(d) {
    if (d.contacts) state.contacts = d.contacts;
    if (d.requests) state.requests = d.requests;
    renderContacts();
    renderRequests();
}

async function loadContacts() {
    try { applySnapshot(await api('GET', '/api/contacts')); }
    catch (e) { toast(e.message, 'error'); }
}

function renderRequests() {
    const { incoming, outgoing } = state.requests;
    els.incomingRequests.classList.toggle('hidden', !incoming.length);
    els.incomingList.innerHTML = incoming.map(r => `
        <li class="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/60 dark:bg-indigo-950/30 p-3 flex flex-wrap items-center gap-3">
            <div class="w-10 h-10 shrink-0 rounded-full bg-gradient-to-tr from-indigo-500 to-violet-500 text-white flex items-center justify-center font-semibold">${escapeHtml(initials(r.from.displayName))}</div>
            <div class="flex-1 min-w-[8rem]">
                <p class="font-medium truncate">${escapeHtml(r.from.displayName)} <span class="text-xs text-slate-400 font-normal">@${escapeHtml(r.from.username)}</span></p>
                <p class="text-xs text-slate-500 dark:text-slate-400">wants to connect · speaks ${langFlag(r.from.lang)} ${escapeHtml(langName(r.from.lang))}</p>
            </div>
            <div class="flex gap-2">
                <button data-req-accept="${r.id}" class="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium px-3 py-1.5">Accept</button>
                <button data-req-decline="${r.id}" class="rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-medium px-3 py-1.5">Decline</button>
                <button data-req-block="${r.from.id}" title="Block" class="rounded-lg text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-medium px-2 py-1.5">Block</button>
            </div>
        </li>`).join('');
    els.outgoingRequests.classList.toggle('hidden', !outgoing.length);
    els.outgoingCount.textContent = outgoing.length;
    els.outgoingList.innerHTML = outgoing.map(r => `
        <li class="py-2 flex items-center justify-between gap-2">
            <span>@${escapeHtml(r.username)} <span class="text-xs text-slate-400">· pending</span></span>
            <button data-req-cancel="${r.id}" class="text-xs text-slate-500 hover:text-rose-600 underline">Cancel</button>
        </li>`).join('');
    // Empty state only when there's truly nothing to show.
    els.contactsEmpty.classList.toggle('hidden', state.contacts.length > 0 || incoming.length > 0);
}

async function requestAction(method, path, okMsg) {
    try {
        applySnapshot(await api(method, path));
        if (okMsg) toast(okMsg, 'success');
    } catch (e) { toast(e.message, 'error'); }
}

async function blockUser(id, name) {
    if (!confirm(`Block ${name}? They will be removed from your contacts and can't call you or send you requests. You can unblock them on your account page.`)) return;
    try {
        applySnapshot(await api('POST', '/api/blocks', { userId: id }));
        toast(`${name} is blocked`, 'info');
    } catch (e) { toast(e.message, 'error'); }
}

/* --- Add contact dialog --- */

function setAddTab(name) {
    document.querySelectorAll('[data-addpane]').forEach(p => p.classList.toggle('hidden', p.dataset.addpane !== name));
    document.querySelectorAll('[data-addtab]').forEach(b => {
        const on = b.dataset.addtab === name;
        b.classList.toggle('bg-white', on);
        b.classList.toggle('dark:bg-slate-900', on);
        b.classList.toggle('shadow-sm', on);
        b.classList.toggle('text-slate-500', !on);
    });
    if (name === 'invite') loadInvites();
    if (name === 'code') els.codeInput.focus();
    if (name === 'username') els.requestInput.focus();
}

const inviteUrl = (code) => `${location.origin}${location.pathname.replace(/[^/]*$/, '')}invite.html?code=${code}`;

function showInvite(code) {
    els.inviteBox.classList.remove('hidden');
    els.inviteCode.textContent = code;
    els.inviteLink.value = inviteUrl(code);
    const local = ['localhost', '127.0.0.1'].includes(location.hostname);
    els.inviteLocalNote.classList.toggle('hidden', !local);
    els.createInviteBtn.textContent = 'Create another invite link';
}

function renderInvites(invites) {
    const shown = els.inviteCode.textContent;
    const others = invites.filter(i => i.code !== shown || els.inviteBox.classList.contains('hidden'));
    els.activeInvitesWrap.classList.toggle('hidden', !invites.length);
    els.activeInvites.innerHTML = invites.map(i => `
        <li class="py-2 flex items-center justify-between gap-2">
            <button data-show-invite="${i.code}" class="font-mono tracking-wider hover:underline">${escapeHtml(i.code)}</button>
            <span class="text-xs text-slate-400">expires ${new Date(i.expiresAt * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' })}</span>
            <button data-revoke="${i.code}" class="text-xs text-rose-600 hover:underline">Cancel</button>
        </li>`).join('');
    return others;
}

async function loadInvites() {
    try { renderInvites((await api('GET', '/api/invites')).invites); } catch { /* ignore */ }
}

function initAddDialog() {
    els.addContactBtn.addEventListener('click', () => {
        els.inviteBox.classList.add('hidden');
        els.createInviteBtn.textContent = 'Create invite link';
        els.addDialog.showModal();
        setAddTab('invite');
        refreshIcons();
    });
    els.addDialog.querySelector('[data-close]').addEventListener('click', () => els.addDialog.close());
    document.querySelectorAll('[data-addtab]').forEach(b => b.addEventListener('click', () => setAddTab(b.dataset.addtab)));
    if (navigator.share) els.shareInviteBtn.classList.remove('hidden');

    els.createInviteBtn.addEventListener('click', async () => {
        els.createInviteBtn.disabled = true;
        try {
            const d = await api('POST', '/api/invites');
            showInvite(d.invite.code);
            renderInvites(d.invites);
        } catch (e) { toast(e.message, 'error'); }
        finally { els.createInviteBtn.disabled = false; }
    });
    els.copyInviteBtn.addEventListener('click', () => copyToClipboard(
        `Let's talk on VoxTranslate — you speak your language, I hear mine. Open ${els.inviteLink.value} (or enter code ${els.inviteCode.textContent}).`,
        'Invite copied'));
    els.shareInviteBtn.addEventListener('click', () => navigator.share({
        title: 'VoxTranslate invite',
        text: `Let's talk on VoxTranslate. Code: ${els.inviteCode.textContent}`,
        url: els.inviteLink.value,
    }).catch(() => {}));
    els.activeInvites.addEventListener('click', async (e) => {
        const show = e.target.closest('[data-show-invite]');
        if (show) { showInvite(show.dataset.showInvite); return; }
        const rv = e.target.closest('[data-revoke]');
        if (!rv) return;
        try {
            const d = await api('DELETE', `/api/invites/${encodeURIComponent(rv.dataset.revoke)}`);
            if (els.inviteCode.textContent === rv.dataset.revoke) els.inviteBox.classList.add('hidden');
            renderInvites(d.invites);
            toast('Invite cancelled — that link no longer works', 'info');
        } catch (err) { toast(err.message, 'error'); }
    });

    els.codeInput.addEventListener('input', () => {
        const raw = els.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
        els.codeInput.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
    });
    els.codeForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = els.codeForm.querySelector('button');
        btn.disabled = true;
        try {
            const d = await api('POST', `/api/invites/${encodeURIComponent(els.codeInput.value)}/accept`);
            applySnapshot(d);
            els.codeInput.value = '';
            els.addDialog.close();
            toast(`You and ${d.contact.displayName} are now contacts`, 'success');
        } catch (err) { toast(err.message, 'error'); }
        finally { btn.disabled = false; }
    });

    els.requestForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = els.requestForm.querySelector('button');
        btn.disabled = true;
        try {
            const d = await api('POST', '/api/requests', { username: els.requestInput.value.trim() });
            applySnapshot(d);
            els.requestInput.value = '';
            toast(d.message, 'success');
        } catch (err) { toast(err.message, 'error'); }
        finally { btn.disabled = false; }
    });
}

function fmtDuration(s) {
    if (!s) return '';
    const m = Math.floor(s / 60), sec = s % 60;
    return m ? `${m} min ${sec} s` : `${sec} s`;
}

function fmtWhen(ts) {
    const d = new Date(ts * 1000);
    const today = new Date();
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return time;
    const yest = new Date(today); yest.setDate(today.getDate() - 1);
    if (d.toDateString() === yest.toDateString()) return `Yesterday ${time}`;
    return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

function callLabel(c) {
    if (c.status === 'ended' || c.answeredAt) return { text: fmtDuration(c.duration) || 'Answered', cls: '' };
    if (c.status === 'declined') return { text: c.direction === 'outgoing' ? 'Declined' : 'You declined', cls: 'text-rose-500' };
    if (c.status === 'cancelled') return { text: c.direction === 'outgoing' ? 'Cancelled' : 'Missed', cls: c.direction === 'outgoing' ? '' : 'text-rose-500' };
    if (c.status === 'missed') return { text: c.direction === 'outgoing' ? 'No answer' : 'Missed', cls: c.direction === 'outgoing' ? '' : 'text-rose-500' };
    return { text: 'Failed', cls: 'text-rose-500' };
}

async function loadHistory() {
    try {
        const { calls } = await api('GET', '/api/calls?limit=50');
        els.historyEmpty.classList.toggle('hidden', calls.length > 0);
        markCallsSeen();
        els.historyList.innerHTML = calls.map(c => {
            const l = callLabel(c);
            const icon = c.direction === 'outgoing' ? 'phone-outgoing' : (l.cls ? 'phone-missed' : 'phone-incoming');
            return `
            <li>
                <button data-history="${c.id}" class="w-full text-left py-2.5 flex items-center gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 rounded-lg px-1">
                    <i data-lucide="${icon}" class="w-4 h-4 shrink-0 ${l.cls || 'text-slate-400'}"></i>
                    <div class="flex-1 min-w-0">
                        <p class="text-sm font-medium truncate ${l.cls}">${escapeHtml(c.other.displayName)}</p>
                        <p class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(l.text)}${c.messageCount ? ` · ${c.messageCount} message${c.messageCount > 1 ? 's' : ''}` : ''}</p>
                    </div>
                    <span class="text-xs text-slate-400 shrink-0">${escapeHtml(fmtWhen(c.startedAt))}</span>
                </button>
            </li>`;
        }).join('');
        refreshIcons();
    } catch (e) { console.warn(e); }
}

async function openHistory(callId) {
    try {
        const { call, messages } = await api('GET', `/api/calls/${callId}`);
        const l = callLabel(call);
        els.historyTitle.textContent = `${call.direction === 'outgoing' ? 'Call to' : 'Call from'} ${call.other.displayName}`;
        els.historySub.textContent = `${fmtWhen(call.startedAt)} · ${l.text} · ${langName(call.myLang)} ↔ ${langName(call.otherLang)}`;
        els.historyMessages.innerHTML = '';
        if (!messages.length) {
            els.historyMessages.innerHTML = '<p class="text-sm text-slate-400 text-center py-6">Nothing was said in this call.</p>';
        }
        for (const m of messages) {
            addBubble(els.historyMessages, {
                mine: m.mine,
                who: m.mine ? 'You' : call.other.displayName,
                main: m.text,
                sub: m.translated ? (m.mine ? `${call.other.displayName} heard: ${m.translated}` : `You heard: ${m.translated}`) : '',
            });
        }
        els.historyCallBtn.dataset.userId = call.other.id;
        els.historyDialog.showModal();
        refreshIcons();
    } catch (e) { toast(e.message, 'error'); }
}

async function removeContact(id) {
    const c = state.contacts.find(x => x.id === id);
    if (!c || !confirm(`Remove ${c.displayName}? You'll need a new invite or request to call each other again.`)) return;
    try { applySnapshot(await api('DELETE', `/api/contacts/${id}`)); }
    catch (e) { toast(e.message, 'error'); }
}

/* ============================================================
 * Realtime events
 * ============================================================ */

function initRealtime() {
    const rt = state.rt;
    rt.on('open', () => { els.connBanner.classList.add('hidden'); loadContacts(); });
    rt.on('close', () => {
        els.connBanner.classList.remove('hidden');
        if (session) endSession('Connection to the server was lost.');
        hideIncoming();
    });
    rt.on('hello', (m) => { state.me = m.user; renderMe(); });
    rt.on('me_updated', (m) => { state.me = m.user; syncLocalSettings(m.user); renderMe(); });
    rt.on('presence', (m) => {
        const c = state.contacts.find(x => x.id === m.userId);
        if (c) { c.online = m.online; c.busy = m.busy; renderContacts(); }
    });
    rt.on('contacts_changed', () => loadContacts());
    rt.on('request_received', (m) => {
        toast(`${m.from.displayName} (@${m.from.username}) wants to connect`, 'info');
        notify(`${m.from.displayName} wants to connect`);
        setPane('contacts');
        loadContacts();
    });
    rt.on('request_accepted', (m) => { toast(`${m.user.displayName} accepted — you can call each other now`, 'success'); loadContacts(); });
    rt.on('invite_accepted', (m) => { toast(`${m.user.displayName} joined with your invite — you're now contacts`, 'success'); loadContacts(); });
    rt.on('contact_updated', (m) => {
        const c = state.contacts.find(x => x.id === m.user.id);
        if (c) { Object.assign(c, m.user); renderContacts(); }
        if (session?.other.id === m.user.id) Object.assign(session.other, m.user);
    });

    rt.on('ringing', (m) => {
        if (!session) { state.rt.send({ type: 'cancel', callId: m.callId }); return; } // hung up before it rang
        if (session.callId) return;
        session.callId = m.callId;
        session.other = m.user;
        setStatus(`Calling ${m.user.displayName}…`, `${langFlag(m.user.lang)} ${langName(m.user.lang)}`);
        setActivity('Ringing…');
        startRingback();
    });
    rt.on('call_failed', (m) => {
        const name = m.user?.displayName || session?.other?.displayName || 'They';
        const msgs = {
            offline: `${name} is offline. They'll see a missed call.`,
            busy: `${name} is in another call.`,
            you_busy: 'You are already in a call.',
            not_found: 'That user no longer exists.',
            not_contact: 'You can only call your contacts.',
        };
        toast(msgs[m.reason] || 'Call failed.', 'warning');
        endSession(null);
        loadHistory();
    });
    rt.on('incoming', (m) => showIncoming(m));
    rt.on('call_taken', (m) => { if (state.incoming?.callId === m.callId) hideIncoming(); });
    rt.on('accepted', (m) => onAccepted(m));
    rt.on('call_ended', (m) => onCallEnded(m));
    rt.on('call_gone', (m) => {
        if (state.incoming?.callId === m.callId) { hideIncoming(); toast('That call has already ended.', 'info'); }
    });
    rt.on('missed_call', (m) => {
        toast(`Missed call from ${m.from.displayName}`, 'warning');
        notify(`Missed call from ${m.from.displayName}`);
        loadHistory();
    });

    rt.on('say', (m) => { if (isCurrent(m)) session.incomingQueue = session.incomingQueue.then(() => receiveSpeech(m)).catch(e => console.warn(e)); });
    rt.on('heard', (m) => { if (isCurrent(m)) showHeard(m.id, m.text); });
    rt.on('speaking', (m) => { if (isCurrent(m)) setActivity(m.on ? `${session.other.displayName} is talking…` : ''); });
    rt.on('cam', (m) => { if (isCurrent(m)) { session.remoteCamOn = m.on; updateRemoteVideo(); } });
    rt.on('signal', (m) => { if (isCurrent(m)) onSignal(m.data); });
    rt.on('interim', (m) => {
        if (!isCurrent(m)) return;
        const t = String(m.text || '').trim();
        if (t) setCaption(null, `${session.other.displayName}: ${t}…`);
    });
    rt.on('want_audio', (m) => {
        if (!isCurrent(m)) return;
        session.wantAudio = !!m.on;
        setSendMyVoice(!!m.on);
    });

    rt.connect();
}

const isCurrent = (m) => session && session.answered && session.callId === m.callId;

/* ============================================================
 * Incoming call
 * ============================================================ */

function showIncoming(m) {
    if (session) return; // server marks us busy, but be safe
    state.incoming = m;
    els.incomingAvatar.textContent = initials(m.from.displayName);
    els.incomingName.textContent = m.from.displayName;
    els.incomingSub.textContent = `is calling you · speaks ${langFlag(m.from.lang)} ${langName(m.from.lang)}`;
    els.incomingOverlay.classList.remove('hidden');
    startRingtone();
    flashTitle(`📞 ${m.from.displayName} is calling`);
    notify(`${m.from.displayName} is calling you`);
    refreshIcons();
}

function hideIncoming() {
    if (!state.incoming) return;
    state.incoming = null;
    els.incomingOverlay.classList.add('hidden');
    stopTone();
    flashTitle(null);
}

function acceptIncoming() {
    const inc = state.incoming;
    if (!inc) return;
    unlockAudio();
    session = newSession({ callId: inc.callId, other: inc.from, role: 'callee' });
    hideIncoming();
    showCallView();
    setStatus(inc.from.displayName, 'Connecting…');
    state.rt.send({ type: 'accept', callId: inc.callId });
}

function declineIncoming() {
    const inc = state.incoming;
    if (!inc) return;
    state.rt.send({ type: 'decline', callId: inc.callId });
    hideIncoming();
}

function flashTitle(text) {
    clearInterval(state.titleFlash);
    document.title = 'VoxTranslate — Calls';
    if (!text) return;
    let on = false;
    state.titleFlash = setInterval(() => { on = !on; document.title = on ? text : 'VoxTranslate — Calls'; }, 1000);
}

function notify(text) {
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification('VoxTranslate', { body: text, tag: 'voxt-call' }); } catch { /* ignore */ }
}

/* ============================================================
 * Call session
 * ============================================================ */

function newSession({ callId = null, other, role }) {
    return {
        callId, other, role,
        answered: false,
        incomingQueue: Promise.resolve(),
        msgCounter: 0,
        pc: null,
        videoTx: null,
        pendingIce: [],
        remoteCamOn: false,
        timerId: null,
        captionTimer: null,
    };
}

function startCall(userId) {
    if (session) { toast('You are already in a call.', 'warning'); return; }
    const c = state.contacts.find(x => x.id === userId) || { id: userId, displayName: '…', lang: '' };
    if (!state.rt.connected) { toast('Not connected to the server yet.', 'warning'); return; }
    unlockAudio();
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    session = newSession({ other: c, role: 'caller' });
    showCallView();
    setStatus(`Calling ${c.displayName}…`, '');
    setActivity('Connecting…');
    state.rt.send({ type: 'call', to: userId });
}

function onAccepted(m) {
    if (!session || session.callId !== m.callId) return;
    stopTone();
    session.answered = true;
    session.other = m.user;
    session.role = m.role;
    const o = session.other;
    setStatus(o.displayName, `${langFlag(o.lang)} ${langName(o.lang)} → ${langFlag(state.me.lang)} ${langName(state.me.lang)}`);
    setActivity('');
    els.avatar.textContent = initials(o.displayName);
    els.voiceInfo.textContent = `${o.displayName}'s words are read to you with: ${describeVoice(state.me.lang)}`;
    els.transcript.innerHTML = '';
    addSystemLine(`Connected with ${o.displayName}. They speak ${langName(o.lang)}.`);
    startTimer();
    els.micBtn.disabled = false;
    setMic(true);
    setupPeer();
    if (hearOriginal) state.rt.send({ type: 'want_audio', callId: session.callId, on: true });
    els.remoteAudio.muted = !hearOriginal;
}

function onCallEnded(m) {
    if (state.incoming?.callId === m.callId) {
        hideIncoming();
        if (m.status === 'cancelled' || m.status === 'missed') toast(`Missed call`, 'warning');
        loadHistory();
        return;
    }
    if (!session || session.callId !== m.callId) return;
    const name = session.other.displayName;
    const byMe = m.by === state.me.id;
    let text = null;
    if (m.status === 'declined') text = `${name} declined the call.`;
    else if (m.status === 'missed') text = `${name} didn't answer.`;
    else if (m.status === 'ended' && !byMe) text = m.reason === 'disconnected' ? `${name} lost connection.` : `${name} ended the call.`;
    endSession(text);
}

function hangUp() {
    if (!session) return;
    if (session.callId) {
        state.rt.send({ type: session.answered ? 'hangup' : 'cancel', callId: session.callId });
    }
    endSession(null);
}

function endSession(message) {
    if (!session) return;
    const s = session;
    session = null;
    stopTone();
    playHangupTone();
    setMic(false);
    stopTts();
    clearInterval(s.timerId);
    clearTimeout(s.captionTimer);
    stopMyVoice();
    s.pc?.close();
    stopCamera(false);
    els.remoteAudio.srcObject = null;
    rec.ttsActive = false;
    echoDrops = 0;
    spokenRecently.length = 0;
    interimLast = '';
    els.remoteVideo.srcObject = null;
    updateRemoteVideo();
    els.micBtn.disabled = true;
    els.speakRing.classList.add('hidden');
    els.callView.classList.add('hidden');
    els.hubView.classList.remove('hidden');
    setTabBarHidden(false);
    if (message) toast(message, 'info');
    setTimeout(loadHistory, 300);
    loadContacts();
}

function showCallView() {
    setTabBarHidden(true);
    els.hubView.classList.add('hidden');
    els.callView.classList.remove('hidden');
    els.avatar.textContent = initials(session.other.displayName);
    els.callTimer.textContent = '';
    els.captionMain.textContent = '';
    els.captionSub.textContent = '';
    els.myLive.textContent = '';
    els.micBtn.disabled = true;
    updateMicUI();
    updateCamUI();
    refreshIcons();
}

function setStatus(text, sub = '') {
    els.statusText.textContent = text;
    els.statusSub.textContent = sub;
}

function setActivity(text) { els.activity.textContent = text; }

function startTimer() {
    const start = Date.now();
    const tick = () => {
        const secs = Math.floor((Date.now() - start) / 1000);
        els.callTimer.textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    };
    tick();
    session.timerId = setInterval(tick, 1000);
}

/* --- subtitles & transcript --- */

let captionsOn = true;

function setCaption(main, sub) {
    if (!session) return;
    clearTimeout(session.captionTimer);
    if (main !== null) els.captionMain.textContent = main;
    if (sub !== null) els.captionSub.textContent = sub;
    els.captionBox.classList.toggle('invisible', !captionsOn);
    session.captionTimer = setTimeout(() => { els.captionMain.textContent = ''; els.captionSub.textContent = ''; }, 12000);
}

let myLiveTimer = null;
function setMyLive(text, clearAfter = 0) {
    clearTimeout(myLiveTimer);
    els.myLive.textContent = text;
    if (clearAfter) myLiveTimer = setTimeout(() => { els.myLive.textContent = ''; }, clearAfter);
}

function addBubble(container, { mine, who, main, sub }) {
    const el = document.createElement('div');
    el.className = `flex ${mine ? 'justify-end' : 'justify-start'}`;
    el.innerHTML = `
        <div class="max-w-[85%] rounded-2xl px-4 py-2.5 ${mine ? 'bg-indigo-600 text-white rounded-br-md' : 'bg-slate-100 dark:bg-slate-800 rounded-bl-md'}">
            <p data-who class="text-[11px] font-semibold opacity-70 mb-0.5"></p>
            <p data-main class="text-[15px] leading-snug"></p>
            <p data-sub class="text-xs mt-1 ${mine ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'}"></p>
        </div>`;
    el.querySelector('[data-who]').textContent = who;
    el.querySelector('[data-main]').textContent = main;
    el.querySelector('[data-sub]').textContent = sub || '';
    container.appendChild(el);
    container.scrollTop = container.scrollHeight;
    return { el, main: el.querySelector('[data-main]'), sub: el.querySelector('[data-sub]') };
}

function addSystemLine(text) {
    const p = document.createElement('p');
    p.className = 'text-xs text-center text-slate-400';
    p.textContent = text;
    els.transcript.appendChild(p);
}

/* --- speech in / out --- */

function sendSpeech(text) {
    text = text.trim();
    if (!text || !session?.answered) return;
    const id = `${Date.now()}-${++session.msgCounter}`;
    state.rt.send({ type: 'say', callId: session.callId, id, text, lang: state.me.lang });
    const b = addBubble(els.transcript, { mine: true, who: 'You', main: text, sub: `${session.other.displayName} hears: …` });
    b.el.dataset.msgId = id;
    setMyLive(`You: “${text}”`, 5000);
}

function showHeard(id, text) {
    const el = els.transcript.querySelector(`[data-msg-id="${CSS.escape(String(id))}"]`);
    if (el) el.querySelector('[data-sub]').textContent = `${session.other.displayName} heard: ${text}`;
}

async function receiveSpeech(m) {
    const s = session;
    const original = String(m.text || '');
    if (!original || !s) return;
    const from = findLanguage(m.lang) ? m.lang : s.other.lang;
    const b = addBubble(els.transcript, { mine: false, who: s.other.displayName, main: '…translating', sub: original });
    setActivity('Translating…');
    let translated;
    try {
        translated = await translate(original, from, state.me.lang);
    } catch (e) {
        console.warn('Translation failed', e);
        b.main.textContent = original;
        b.sub.textContent = 'Could not translate – showing original';
        setCaption(original, 'Could not translate');
        setActivity('');
        return;
    }
    if (session !== s) return;
    b.main.textContent = translated;
    state.rt.send({ type: 'heard', callId: s.callId, id: m.id, text: translated });
    setCaption(translated, `${s.other.displayName}: “${original}”`);
    await speakAndWait(translated);
    if (session === s) setActivity('');
}

function speakAndWait(text) {
    return new Promise((resolve) => {
        const echo = rememberSpoken(text);
        if (turnTaking) pauseRecognitionForTts();
        rec.ttsActive = true;
        duckOriginal(true);
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            echo.until = Date.now() + 4000; // the room still echoes for a moment
            els.speakRing.classList.add('hidden');
            duckOriginal(false);
            if (turnTaking) resumeRecognitionAfterTts();
            else { rec.ttsActive = false; updateMicUI(); }
            resolve();
        };
        speak(text, state.me.lang, {
            rate: parseFloat(els.speechRate.value) || 1,
            onStart: () => { els.speakRing.classList.remove('hidden'); if (session) setActivity(`🔊 ${session.other.displayName} (translated)`); },
            onEnd: finish,
        });
        setTimeout(finish, 30000 + text.length * 150); // never block the queue forever
    });
}

/* --- echo filter (full duplex without headphones) ---
 * Your mic can hear the translation coming out of your speakers. It's spoken in YOUR
 * language, so the recogniser would happily turn it back into text and send it to the
 * other person. Anything that closely matches what was just read aloud is dropped. */

const spokenRecently = [];  // { words: Set, until }
let echoDrops = 0;

const normWords = (t) => String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);

function rememberSpoken(text) {
    const entry = { words: new Set(normWords(text)), until: Date.now() + 60000 };
    spokenRecently.push(entry);
    while (spokenRecently.length > 6) spokenRecently.shift();
    return entry;
}

function isEcho(text) {
    const words = normWords(text);
    if (!words.length) return false;
    const now = Date.now();
    for (const e of spokenRecently) {
        if (e.until < now) continue;
        const hits = words.filter(w => e.words.has(w)).length;
        // Mostly words we just played → it's our own speaker. Short bits need a full match.
        if ((words.length >= 3 && hits / words.length >= 0.6) || (words.length < 3 && hits === words.length)) return true;
    }
    return false;
}

function noteEchoDropped(text) {
    console.debug('Dropped echo of translation:', text);
    echoDrops++;
    if (echoDrops === 3 && !turnTaking && !hearOriginal) {
        toast('Your mic is picking up the translation. Headphones give the most natural calls.', 'info');
    }
}

/* --- hands-free speech recognition --- */

const rec = {
    recognition: null,
    micOn: false,
    recognizing: false,
    ttsActive: false,
    restartTimer: null,
    quickFailures: 0,
    lastStart: 0,
    speakingSent: false,
    speakingTimer: null,
};

function initRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    const r = new SR();
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;

    r.onstart = () => { rec.recognizing = true; rec.lastStart = Date.now(); updateMicUI(); };
    r.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
            const res = event.results[i];
            const t = res[0].transcript;
            if (res.isFinal) {
                if (isEcho(t)) noteEchoDropped(t);
                else sendSpeech(t);
            } else {
                interim += t;
            }
        }
        const live = interim.trim() && !isEcho(interim) ? interim.trim() : '';
        if (live) setMyLive(`You: ${live}…`);
        setSpeakingSignal(!!live);
        sendInterim(live);
        if (event.results[event.results.length - 1]?.isFinal) rec.quickFailures = 0;
    };
    r.onerror = (e) => {
        if (e.error === 'no-speech' || e.error === 'aborted') return;
        console.warn('Recognition error:', e.error);
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
            toast(window.isSecureContext
                ? 'Microphone or speech-to-text is blocked. Allow the mic in the address bar (Chrome, Edge or Safari).'
                : insecureContextMessage(), 'error');
            setMic(false);
        } else if (e.error === 'audio-capture') {
            toast('No microphone found.', 'error');
            setMic(false);
        } else if (e.error === 'network') {
            toast('Speech-to-text lost its connection. Retrying…', 'warning');
        }
    };
    r.onend = () => {
        rec.recognizing = false;
        setSpeakingSignal(false);
        sendInterim('');
        updateMicUI();
        if (rec.micOn && !(turnTaking && rec.ttsActive)) scheduleRestart();
    };
    rec.recognition = r;
}

function scheduleRestart() {
    clearTimeout(rec.restartTimer);
    rec.quickFailures = Date.now() - rec.lastStart < 1000 ? rec.quickFailures + 1 : 0;
    if (rec.quickFailures > 5) {
        toast('Speech-to-text keeps stopping. Turn the mic off and on again.', 'warning');
        setMic(false);
        return;
    }
    rec.restartTimer = setTimeout(startRecognition, 250 * (rec.quickFailures + 1));
}

function startRecognition() {
    if (!rec.recognition || rec.recognizing || !rec.micOn || (turnTaking && rec.ttsActive)) return;
    try {
        rec.recognition.lang = state.me.lang;
        rec.recognition.start();
    } catch (e) {
        if (e.name !== 'InvalidStateError') console.warn('Could not start recognition', e);
    }
}

function stopRecognition() {
    clearTimeout(rec.restartTimer);
    if (rec.recognition && rec.recognizing) {
        try { rec.recognition.stop(); } catch { /* already stopped */ }
    }
}

function pauseRecognitionForTts() {
    rec.ttsActive = true;
    stopRecognition();
    updateMicUI();
}

function resumeRecognitionAfterTts() {
    rec.ttsActive = false;
    updateMicUI();
    if (rec.micOn) setTimeout(startRecognition, 300);
}

function setMic(on) {
    if (on && !rec.recognition) {
        toast('Speech-to-text is not available in this browser. Use Chrome, Edge or Safari.', 'warning');
        on = false;
    }
    rec.micOn = on;
    rec.quickFailures = 0;
    if (on) startRecognition(); else stopRecognition();
    updateMicUI();
}

function setSpeakingSignal(on) {
    clearTimeout(rec.speakingTimer);
    const send = (v) => session?.answered && state.rt.send({ type: 'speaking', callId: session.callId, on: v });
    if (on && !rec.speakingSent) { rec.speakingSent = true; send(true); }
    if (on) rec.speakingTimer = setTimeout(() => setSpeakingSignal(false), 4000);
    if (!on && rec.speakingSent) { rec.speakingSent = false; send(false); }
}

/* Their screen shows your words live while you talk (original language). */
let interimTimer = null, interimLast = '', interimPending = null;
function sendInterim(text) {
    if (!session?.answered) return;
    text = text.slice(-200);
    if (text === interimLast) return;
    interimPending = text;
    if (interimTimer) return;
    const flush = () => {
        interimTimer = null;
        if (interimPending === null || interimPending === interimLast) return;
        interimLast = interimPending;
        state.rt.send({ type: 'interim', callId: session?.callId, text: interimPending });
        interimPending = null;
    };
    if (!text) { flush(); return; }
    interimTimer = setTimeout(flush, 250);
}

function updateMicUI() {
    const b = els.micBtn;
    const live = rec.micOn && rec.recognizing;
    b.classList.toggle('bg-white/15', rec.micOn);
    b.classList.toggle('bg-white', !rec.micOn);
    b.classList.toggle('text-slate-900', !rec.micOn);
    b.classList.toggle('hover:bg-white/25', rec.micOn);
    b.innerHTML = `<i data-lucide="${rec.micOn ? 'mic' : 'mic-off'}" class="w-6 h-6"></i>`;
    els.listenRing.classList.toggle('hidden', !live);
    els.micState.textContent = !rec.micOn ? 'Muted' : (turnTaking && rec.ttsActive) ? 'Paused' : live ? 'Listening' : 'Mic';
    refreshIcons();
}

/* ============================================================
 * Video (WebRTC). Only pictures are sent; voices are the translations.
 * One video transceiver is set up at the start; turning the camera on/off
 * just swaps its track, so no renegotiation is needed.
 * ============================================================ */

let localStream = null;

/* --- Second channel: the other person's real voice, quietly under the translation --- */

let hearOriginal = false;   // I want to hear their real voice
let micStream = null;       // my real voice, sent only when they asked for it
const ORIGINAL_VOLUME = 0.6, DUCKED_VOLUME = 0.12;

function duckOriginal(on) {
    els.remoteAudio.volume = on ? DUCKED_VOLUME : ORIGINAL_VOLUME;
}

function setHearOriginal(on) {
    hearOriginal = on;
    try { localStorage.setItem('voxt_hear_original', on ? '1' : '0'); } catch { /* ignore */ }
    els.remoteAudio.muted = !on;
    if (on) els.remoteAudio.play?.().catch(() => {});
    if (session?.answered) state.rt.send({ type: 'want_audio', callId: session.callId, on });
    updateVoiceUI();
}

function updateVoiceUI() {
    const b = els.voiceBtn;
    b.classList.toggle('bg-white', hearOriginal);
    b.classList.toggle('text-slate-900', hearOriginal);
    b.classList.toggle('bg-white/15', !hearOriginal);
    b.classList.toggle('hover:bg-white/25', !hearOriginal);
    els.voiceState.textContent = hearOriginal ? 'Their voice' : 'Voice off';
}

/** They want to hear my real voice: start sending my mic (with echo cancellation). */
async function setSendMyVoice(on) {
    const s = session;
    if (!s?.audioTx) { s && (s.wantAudio = on); return; }
    if (on && !micStream) {
        try {
            micStream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false,
            });
        } catch (e) {
            console.warn('Could not share real voice', e);
            return;
        }
        if (session !== s) { stopMyVoice(); return; }
        await s.audioTx.sender.replaceTrack(micStream.getAudioTracks()[0]).catch(() => {});
    } else if (!on) {
        stopMyVoice();
    }
}

function stopMyVoice() {
    session?.audioTx?.sender.replaceTrack(null).catch(() => {});
    micStream?.getTracks().forEach(t => t.stop());
    micStream = null;
}

function setupPeer() {
    if (!session || session.pc || !('RTCPeerConnection' in window)) return;
    const s = session;
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    s.pc = pc;
    pc.onicecandidate = (e) => {
        if (e.candidate) state.rt.send({ type: 'signal', callId: s.callId, data: { candidate: e.candidate } });
    };
    pc.ontrack = (e) => {
        if (e.track.kind === 'audio') {
            els.remoteAudio.srcObject = new MediaStream([e.track]);
            els.remoteAudio.muted = !hearOriginal;
            duckOriginal(rec.ttsActive);
            els.remoteAudio.play?.().catch(() => {});
            return;
        }
        els.remoteVideo.srcObject = new MediaStream([e.track]);
        updateRemoteVideo();
    };
    pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && session === s && (localStream || s.remoteCamOn)) {
            toast('Video could not connect on this network. Voice translation still works.', 'warning');
        }
    };
    if (s.role === 'caller') {
        s.audioTx = pc.addTransceiver('audio', { direction: 'sendrecv' });
        s.videoTx = pc.addTransceiver('video', { direction: 'sendrecv' });
        if (localStream) s.videoTx.sender.replaceTrack(localStream.getVideoTracks()[0]);
        if (s.wantAudio) setSendMyVoice(true);
        pc.createOffer()
            .then(offer => pc.setLocalDescription(offer))
            .then(() => state.rt.send({ type: 'signal', callId: s.callId, data: { sdp: pc.localDescription } }))
            .catch(e => console.warn('Offer failed', e));
    }
}

async function onSignal(data) {
    const s = session;
    if (!s || !data) return;
    if (!s.pc) setupPeer();
    const pc = s.pc;
    if (!pc) return;
    try {
        if (data.sdp) {
            await pc.setRemoteDescription(data.sdp);
            if (data.sdp.type === 'offer') {
                s.videoTx = pc.getTransceivers().find(t => t.receiver.track?.kind === 'video') || null;
                s.audioTx = pc.getTransceivers().find(t => t.receiver.track?.kind === 'audio') || null;
                if (s.videoTx) {
                    s.videoTx.direction = 'sendrecv';
                    if (localStream) await s.videoTx.sender.replaceTrack(localStream.getVideoTracks()[0]);
                }
                if (s.audioTx) {
                    s.audioTx.direction = 'sendrecv';
                    if (s.wantAudio) setSendMyVoice(true);
                }
                await pc.setLocalDescription(await pc.createAnswer());
                state.rt.send({ type: 'signal', callId: s.callId, data: { sdp: pc.localDescription } });
            }
            for (const c of s.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        } else if (data.candidate) {
            if (pc.remoteDescription) await pc.addIceCandidate(data.candidate).catch(() => {});
            else s.pendingIce.push(data.candidate);
        }
    } catch (e) {
        console.warn('Signal handling failed', e);
    }
}

async function toggleCamera() {
    if (localStream) { stopCamera(true); return; }
    try {
        localStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
    } catch (e) {
        console.warn('Camera error', e);
        toast(window.isSecureContext ? 'Could not turn on the camera. Allow camera access in the address bar.' : 'The camera only works on https or localhost pages.', 'error');
        return;
    }
    els.localVideo.srcObject = localStream;
    els.localVideo.classList.remove('hidden');
    if (session?.videoTx) await session.videoTx.sender.replaceTrack(localStream.getVideoTracks()[0]).catch(() => {});
    if (session?.answered) state.rt.send({ type: 'cam', callId: session.callId, on: true });
    updateCamUI();
}

function stopCamera(notify) {
    if (!localStream) { updateCamUI(); return; }
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
    els.localVideo.srcObject = null;
    els.localVideo.classList.add('hidden');
    session?.videoTx?.sender.replaceTrack(null).catch(() => {});
    if (notify && session?.answered) state.rt.send({ type: 'cam', callId: session.callId, on: false });
    updateCamUI();
}

function updateCamUI() {
    const on = !!localStream;
    const b = els.camBtn;
    b.classList.toggle('bg-white', on);
    b.classList.toggle('text-slate-900', on);
    b.classList.toggle('bg-white/15', !on);
    b.classList.toggle('hover:bg-white/25', !on);
    b.innerHTML = `<i data-lucide="${on ? 'video' : 'video-off'}" class="w-6 h-6"></i>`;
    refreshIcons();
}

function updateRemoteVideo() {
    const show = !!(session?.remoteCamOn && els.remoteVideo.srcObject);
    els.remoteVideo.classList.toggle('hidden', !show);
    els.remoteShade.classList.toggle('hidden', !show);
    els.avatarWrap.classList.toggle('hidden', show);
    els.avatarSpacer.classList.toggle('hidden', !show);
    if (show) els.remoteVideo.play?.().catch(() => {});
}

/* ============================================================
 * Wiring
 * ============================================================ */

/* Phone layout: one list at a time. */
function setPane(name) {
    els.contactsPane.classList.toggle('hidden', name !== 'contacts');
    els.recentPane.classList.toggle('hidden', name !== 'recent');
    document.querySelectorAll('[data-pane]').forEach(b => {
        const on = b.dataset.pane === name;
        b.classList.toggle('bg-white', on);
        b.classList.toggle('dark:bg-slate-900', on);
        b.classList.toggle('shadow-sm', on);
        b.classList.toggle('text-slate-500', !on);
        b.setAttribute('aria-selected', String(on));
    });
}

async function init() {
    state.me = await requireLogin();
    mountNav('calls');
    renderMe();
    setPane(location.hash === '#recent' ? 'recent' : 'contacts');
    if (new URLSearchParams(location.search).get('added')) {
        toast('Contact added — you can call each other now', 'success');
        history.replaceState(null, '', location.pathname);
    }
    document.querySelectorAll('[data-pane]').forEach(b => b.addEventListener('click', () => {
        setPane(b.dataset.pane);
        history.replaceState(null, '', b.dataset.pane === 'recent' ? '#recent' : '#');
    }));
    initVoices(() => { if (session?.answered) els.voiceInfo.textContent = `${session.other.displayName}'s words are read to you with: ${describeVoice(state.me.lang)}`; });
    initRecognition();
    initAddDialog();
    initRealtime();
    loadContacts();
    loadHistory();

    // Ringing needs sound permission from a click on the page.
    const checkSound = () => els.soundBanner.classList.toggle('hidden', !audioLocked());
    els.soundBanner.addEventListener('click', () => { unlockAudio(); setTimeout(checkSound, 200); });
    document.addEventListener('pointerdown', () => { unlockAudio(); setTimeout(checkSound, 200); });
    setTimeout(checkSound, 500);

    els.contactList.addEventListener('click', (e) => {
        const call = e.target.closest('[data-call]');
        if (call) return startCall(Number(call.dataset.call));
        const rm = e.target.closest('[data-remove]');
        if (rm) { rm.closest('details').open = false; removeContact(Number(rm.dataset.remove)); return; }
        const bl = e.target.closest('[data-block]');
        if (bl) {
            bl.closest('details').open = false;
            const c = state.contacts.find(x => x.id === Number(bl.dataset.block));
            if (c) blockUser(c.id, c.displayName);
        }
    });
    els.historyList.addEventListener('click', (e) => {
        const b = e.target.closest('[data-history]');
        if (b) openHistory(Number(b.dataset.history));
    });
    els.refreshHistoryBtn.addEventListener('click', loadHistory);
    els.incomingList.addEventListener('click', (e) => {
        const a = e.target.closest('[data-req-accept]');
        if (a) return requestAction('POST', `/api/requests/${a.dataset.reqAccept}/accept`, 'Contact added — you can call each other now');
        const d = e.target.closest('[data-req-decline]');
        if (d) return requestAction('POST', `/api/requests/${d.dataset.reqDecline}/decline`, null);
        const b = e.target.closest('[data-req-block]');
        if (b) {
            const r = state.requests.incoming.find(x => String(x.from.id) === b.dataset.reqBlock);
            if (r) blockUser(r.from.id, r.from.displayName);
        }
    });
    els.outgoingList.addEventListener('click', (e) => {
        const c = e.target.closest('[data-req-cancel]');
        if (c) requestAction('DELETE', `/api/requests/${c.dataset.reqCancel}`, 'Request cancelled');
    });
    // Close contact menus when clicking elsewhere.
    document.addEventListener('click', (e) => {
        document.querySelectorAll('#contactList details[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
    });
    els.historyClose.addEventListener('click', () => els.historyDialog.close());
    els.historyCallBtn.addEventListener('click', () => {
        const id = Number(els.historyCallBtn.dataset.userId);
        els.historyDialog.close();
        const c = state.contacts.find(x => x.id === id);
        if (!c) { toast('Add them as a contact to call back.', 'info'); return; }
        if (!c.online) { toast(`${c.displayName} is offline right now.`, 'info'); return; }
        startCall(id);
    });

    els.acceptBtn.addEventListener('click', acceptIncoming);
    els.declineBtn.addEventListener('click', declineIncoming);
    els.hangupBtn.addEventListener('click', hangUp);
    els.micBtn.addEventListener('click', () => setMic(!rec.micOn));
    els.camBtn.addEventListener('click', toggleCamera);
    hearOriginal = readFlag('voxt_hear_original');
    updateVoiceUI();
    els.voiceBtn.addEventListener('click', () => {
        const on = !hearOriginal;
        setHearOriginal(on);
        if (on) toast('You\'ll hear their real voice quietly under the translation. Use headphones so your mic doesn\'t pick it up.', 'info');
    });
    els.turnTakingToggle.checked = turnTaking;
    els.turnTakingToggle.addEventListener('change', () => {
        turnTaking = els.turnTakingToggle.checked;
        try { localStorage.setItem('voxt_turn_taking', turnTaking ? '1' : '0'); } catch { /* ignore */ }
        if (!turnTaking && rec.micOn) startRecognition();
        updateMicUI();
    });
    els.ccBtn.addEventListener('click', () => {
        captionsOn = !captionsOn;
        els.captionBox.classList.toggle('invisible', !captionsOn);
        els.ccBtn.classList.toggle('bg-white', captionsOn);
        els.ccBtn.classList.toggle('text-slate-900', captionsOn);
        els.ccBtn.classList.toggle('bg-white/15', !captionsOn);
    });
    els.transcriptToggle.addEventListener('click', () => {
        const hidden = els.transcript.classList.toggle('hidden');
        els.transcriptToggle.textContent = hidden ? 'Show transcript' : 'Hide transcript';
        if (!hidden) els.transcript.scrollTop = els.transcript.scrollHeight;
    });
    els.speechRate.addEventListener('change', async () => {
        try {
            const { user } = await api('PATCH', '/api/me', { speechRate: Number(els.speechRate.value) });
            state.me = user;
        } catch { /* keep local value */ }
    });
    window.addEventListener('beforeunload', (e) => {
        if (session) { e.preventDefault(); e.returnValue = ''; }
    });
    refreshIcons();
}

init();
