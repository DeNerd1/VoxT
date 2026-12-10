import { LANGUAGES } from './config.js';
import { api, getMe, syncLocalSettings } from './api.js';
import { refreshIcons } from './ui.js';

const $ = (id) => document.getElementById(id);
const loginForm = $('loginForm');
const signupForm = $('signupForm');

function nextUrl() {
    const next = new URLSearchParams(location.search).get('next') || '';
    // Only allow same-site relative paths.
    return /^\/(?!\/)[\w\-./?=&%]*$/.test(next) ? next : 'call.html';
}

function showTab(which) {
    const signup = which === 'signup';
    loginForm.classList.toggle('hidden', signup);
    signupForm.classList.toggle('hidden', !signup);
    for (const [btn, active] of [[$('tabLogin'), !signup], [$('tabSignup'), signup]]) {
        btn.classList.toggle('bg-white', active);
        btn.classList.toggle('dark:bg-slate-900', active);
        btn.classList.toggle('shadow-sm', active);
        btn.classList.toggle('text-slate-500', !active);
        btn.setAttribute('aria-selected', String(active));
    }
    (signup ? signupForm : loginForm).querySelector('input')?.focus();
    history.replaceState(null, '', signup ? '#signup' : '#login');
}

function setError(form, message) {
    const p = form.querySelector('[data-error]');
    p.textContent = message || '';
    p.classList.toggle('hidden', !message);
}

async function submit(form, path, body) {
    const btn = form.querySelector('button');
    setError(form, '');
    btn.disabled = true;
    try {
        const { user } = await api('POST', path, body);
        syncLocalSettings(user);
        location.replace(nextUrl());
    } catch (e) {
        setError(form, e.message);
        btn.disabled = false;
    }
}

async function init() {
    if (await getMe()) { location.replace(nextUrl()); return; }

    const langSel = signupForm.elements.lang;
    langSel.innerHTML = LANGUAGES.map(l => `<option value="${l.code}">${l.flag} ${l.name}</option>`).join('');
    const browser = LANGUAGES.find(l => l.short === (navigator.language || '').split('-')[0]);
    langSel.value = browser?.code || 'en-US';

    $('tabLogin').addEventListener('click', () => showTab('login'));
    $('tabSignup').addEventListener('click', () => showTab('signup'));
    showTab(location.hash === '#signup' ? 'signup' : 'login');

    loginForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const f = loginForm.elements;
        submit(loginForm, '/api/auth/login', { username: f.username.value.trim(), password: f.password.value });
    });
    signupForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const f = signupForm.elements;
        submit(signupForm, '/api/auth/signup', {
            username: f.username.value.trim(),
            displayName: f.displayName.value.trim(),
            lang: f.lang.value,
            password: f.password.value,
        });
    });
    refreshIcons();
}

init();
