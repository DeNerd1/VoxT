import { findLanguage } from './config.js';
import { api, getMe, initials } from './api.js';
import { refreshIcons, showToast } from './ui.js';

const $ = (id) => document.getElementById(id);

function show(view) {
    for (const v of ['loadingView', 'validView', 'invalidView']) $(v).classList.toggle('hidden', v !== view);
}

async function init() {
    refreshIcons();
    const code = (new URLSearchParams(location.search).get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 8) {
        $('invalidText').textContent = 'This link is incomplete. Check that you copied the whole link.';
        show('invalidView');
        return;
    }

    let preview;
    try {
        preview = await api('GET', `/api/invites/${code}/preview`);
    } catch (e) {
        $('invalidText').textContent = e.message;
        show('invalidView');
        return;
    }

    const from = preview.from;
    const lang = findLanguage(from.lang);
    $('fromAvatar').textContent = initials(from.displayName);
    $('fromName').textContent = from.displayName;
    $('acceptName').textContent = from.displayName;
    $('fromSub').textContent = `@${from.username}${lang ? ` · speaks ${lang.flag} ${lang.name}` : ''}`;
    $('expiresNote').textContent = `This invite works once and expires ${new Date(preview.expiresAt * 1000).toLocaleDateString([], { day: 'numeric', month: 'long' })}.`;

    const me = await getMe();
    const next = encodeURIComponent(`/invite.html?code=${code}`);
    if (!me) {
        $('signupLink').href = `login.html?next=${next}#signup`;
        $('loginLink').href = `login.html?next=${next}`;
        $('loggedOutActions').classList.remove('hidden');
    } else {
        $('meName').textContent = `${me.displayName} (@${me.username})`;
        $('loggedInActions').classList.remove('hidden');
        $('acceptBtn').addEventListener('click', async () => {
            $('acceptBtn').disabled = true;
            try {
                await api('POST', `/api/invites/${code}/accept`);
                location.href = 'call.html?added=1';
            } catch (e) {
                showToast(e.message, 'error');
                $('acceptBtn').disabled = false;
            }
        });
    }
    show('validView');
    refreshIcons();
}

init();
