/**
 * Shared app navigation: top header on every page + bottom tab bar on phones.
 * Usage: mountNav('calls' | 'translator' | 'account')
 * Pages provide <header id="appHeader"></header>; the tab bar is added to <body>.
 */
import { api, getMe, initials } from './api.js';
import { refreshIcons, escapeHtml } from './ui.js';

const SEEN_KEY = 'voxt_calls_seen_at';

const LINKS = [
    { id: 'calls', href: 'call.html', icon: 'phone', label: 'Calls' },
    { id: 'translator', href: 'index.html', icon: 'languages', label: 'Translator' },
];

let tabBar = null;

export async function mountNav(active) {
    const header = document.getElementById('appHeader');
    if (!header) return;
    header.className = 'sticky top-0 z-30 backdrop-blur-md bg-white/85 dark:bg-slate-900/85 border-b border-slate-200 dark:border-slate-800';
    renderHeader(header, active, undefined);
    renderTabBar(active, undefined);

    const me = await getMe();
    renderHeader(header, active, me);
    renderTabBar(active, me);
    if (me && active !== 'calls') refreshMissedBadge();
    return me;
}

function renderHeader(header, active, me) {
    const linkCls = (on) => on
        ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800';
    const links = LINKS.map(l => `
        <a href="${l.href}" class="relative inline-flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-medium ${linkCls(active === l.id)}" ${active === l.id ? 'aria-current="page"' : ''}>
            <i data-lucide="${l.icon}" class="w-4 h-4"></i>${l.label}
            ${l.id === 'calls' ? '<span data-missed class="hidden absolute -top-1 -right-1 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold leading-[1.1rem] text-center"></span>' : ''}
        </a>`).join('');

    let account = '';
    if (me === undefined) {
        account = '<span class="w-9 h-9"></span>'; // still loading: keep layout steady
    } else if (me) {
        account = `
        <a href="account.html" title="Your account" class="flex items-center gap-2 pl-1 pr-1 sm:pr-3 py-1 rounded-full border ${active === 'account' ? 'border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/60' : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'}">
            <span class="w-8 h-8 rounded-full bg-gradient-to-tr from-indigo-500 to-violet-500 text-white flex items-center justify-center text-sm font-semibold">${escapeHtml(initials(me.displayName))}</span>
            <span class="hidden sm:block text-sm font-medium max-w-[9rem] truncate">${escapeHtml(me.displayName)}</span>
        </a>`;
    } else {
        account = `<a href="login.html" class="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-indigo-600 hover:bg-indigo-700 text-white"><i data-lucide="log-in" class="w-4 h-4"></i>Log in</a>`;
    }

    header.innerHTML = `
        <div class="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
            <a href="${me ? 'call.html' : 'index.html'}" class="flex items-center gap-2.5 min-w-0">
                <span class="w-9 h-9 shrink-0 rounded-xl bg-gradient-to-tr from-indigo-600 to-violet-500 flex items-center justify-center text-white shadow-md">
                    <i data-lucide="languages" class="w-5 h-5"></i>
                </span>
                <span class="font-bold text-lg tracking-tight">VoxTranslate</span>
            </a>
            <nav class="hidden md:flex items-center gap-1" aria-label="Main">${links}</nav>
            <div class="flex items-center">${account}</div>
        </div>`;
    refreshIcons();
}

function renderTabBar(active, me) {
    if (!tabBar) {
        tabBar = document.createElement('nav');
        tabBar.id = 'tabBar';
        tabBar.setAttribute('aria-label', 'Main');
        tabBar.className = 'md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 pb-[env(safe-area-inset-bottom)]';
        document.body.appendChild(tabBar);
        document.body.classList.add('pb-16', 'md:pb-0');
    }
    const tabs = [
        ...LINKS,
        me === null
            ? { id: 'login', href: 'login.html', icon: 'log-in', label: 'Log in' }
            : { id: 'account', href: 'account.html', icon: 'user-round', label: 'Account' },
    ];
    tabBar.innerHTML = `<div class="grid grid-cols-3 h-16">${tabs.map(t => {
        const on = active === t.id;
        return `
        <a href="${t.href}" class="relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${on ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500 dark:text-slate-400'}" ${on ? 'aria-current="page"' : ''}>
            <span class="relative">
                <i data-lucide="${t.icon}" class="w-6 h-6"></i>
                ${t.id === 'calls' ? '<span data-missed class="hidden absolute -top-1.5 -right-2.5 min-w-[1.1rem] h-[1.1rem] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold leading-[1.1rem] text-center"></span>' : ''}
            </span>
            ${t.label}
        </a>`;
    }).join('')}</div>`;
    refreshIcons();
}

/** Hide the phone tab bar (e.g. during a call). */
export function setTabBarHidden(hidden) {
    if (!tabBar) return;
    tabBar.classList.toggle('hidden', hidden);
    document.body.classList.toggle('pb-16', !hidden);
}

function setMissedBadge(n) {
    document.querySelectorAll('[data-missed]').forEach(el => {
        el.textContent = n > 9 ? '9+' : String(n);
        el.classList.toggle('hidden', !n);
    });
}

/** Missed calls since you last opened the Calls page, plus contact requests waiting for you. */
async function refreshMissedBadge() {
    try {
        const seen = Number(localStorage.getItem(SEEN_KEY) || 0);
        const [{ calls }, { requests }] = await Promise.all([api('GET', '/api/calls?limit=50'), api('GET', '/api/contacts')]);
        const missed = calls.filter(c => c.direction === 'incoming' && !c.answeredAt && c.status !== 'declined' && c.startedAt > seen).length;
        setMissedBadge(missed + requests.incoming.length);
    } catch { /* not important */ }
}

/** The Calls page calls this whenever the user has seen the call list. */
export function markCallsSeen() {
    try { localStorage.setItem(SEEN_KEY, String(Math.floor(Date.now() / 1000))); } catch { /* ignore */ }
    setMissedBadge(0);
}
