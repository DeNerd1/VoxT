import { LANGUAGES } from './config.js';
import { api, requireLogin, logout, syncLocalSettings, initials, getMe } from './api.js';
import { mountNav } from './nav.js';
import { refreshIcons, showToast, escapeHtml } from './ui.js';

const $ = (id) => document.getElementById(id);

function nearestRate(rate) {
    const opts = [0.75, 0.9, 1, 1.2, 1.5];
    return String(opts.reduce((a, b) => (Math.abs(b - rate) < Math.abs(a - rate) ? b : a)));
}

async function withButton(form, fn) {
    const btn = form.querySelector('button');
    btn.disabled = true;
    try { await fn(); }
    catch (e) { showToast(e.message, 'error'); }
    finally { btn.disabled = false; }
}

async function init() {
    const me = await requireLogin();
    mountNav('account');
    const profile = $('profileForm').elements;
    profile.lang.innerHTML = LANGUAGES.map(l => `<option value="${l.code}">${l.flag} ${l.name}</option>`).join('');

    const fill = (u) => {
        $('usernameLabel').textContent = `@${u.username} · others find you by this username`;
        $('bigName').textContent = u.displayName;
        $('bigAvatar').textContent = initials(u.displayName);
        profile.displayName.value = u.displayName;
        profile.lang.value = u.lang;
        profile.speechRate.value = nearestRate(u.speechRate);
        profile.geminiKey.value = u.geminiKey || '';
        $('allowRequests').checked = !!u.allowRequests;
    };
    fill(me);

    $('profileForm').addEventListener('submit', (e) => {
        e.preventDefault();
        withButton(e.target, async () => {
            const { user } = await api('PATCH', '/api/me', {
                displayName: profile.displayName.value,
                lang: profile.lang.value,
                speechRate: Number(profile.speechRate.value),
                geminiKey: profile.geminiKey.value,
            });
            syncLocalSettings(user);
            fill(user);
            await getMe({ refresh: true });
            mountNav('account');
            showToast('Saved', 'success');
        });
    });

    $('passwordForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const f = e.target.elements;
        withButton(e.target, async () => {
            await api('POST', '/api/me/password', { current: f.current.value, new: f.new.value });
            e.target.reset();
            showToast('Password changed', 'success');
        });
    });

    $('allowRequests').addEventListener('change', async (e) => {
        try {
            await api('PATCH', '/api/me', { allowRequests: e.target.checked });
            showToast(e.target.checked ? 'People can send you requests by username' : 'Requests by username are off — only your invite links work', 'success');
        } catch (err) {
            e.target.checked = !e.target.checked;
            showToast(err.message, 'error');
        }
    });

    const renderBlocked = (list) => {
        $('blockedEmpty').classList.toggle('hidden', list.length > 0);
        $('blockedList').innerHTML = list.map(u => `
            <li class="py-2 flex items-center justify-between gap-2">
                <span>${escapeHtml(u.displayName)} <span class="text-slate-400">@${escapeHtml(u.username)}</span></span>
                <button data-unblock="${u.id}" class="text-xs underline text-slate-500 hover:text-indigo-600">Unblock</button>
            </li>`).join('');
    };
    api('GET', '/api/blocks').then(d => renderBlocked(d.blocked)).catch(() => {});
    $('blockedList').addEventListener('click', async (e) => {
        const b = e.target.closest('[data-unblock]');
        if (!b) return;
        try {
            renderBlocked((await api('DELETE', `/api/blocks/${b.dataset.unblock}`)).blocked);
            showToast('Unblocked. To talk again, send them a new invite.', 'info');
        } catch (err) { showToast(err.message, 'error'); }
    });

    $('logoutBtn').addEventListener('click', logout);

    $('deleteForm').addEventListener('submit', (e) => {
        e.preventDefault();
        if (!confirm('Delete your account permanently?')) return;
        withButton(e.target, async () => {
            await api('DELETE', '/api/me', { password: e.target.elements.password.value });
            location.href = 'login.html#signup';
        });
    });

    refreshIcons();
}

init();
