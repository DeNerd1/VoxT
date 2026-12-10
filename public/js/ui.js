/** Small UI helpers shared by both pages (no page-specific element lookups). */
import { TOAST_DURATION_MS } from './config.js';

export function refreshIcons() {
    window.lucide?.createIcons();
}

export function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toastContainer() {
    let c = document.getElementById('toastContainer');
    if (!c) {
        c = document.createElement('div');
        c.id = 'toastContainer';
        document.body.appendChild(c);
    }
    c.className = 'fixed bottom-4 inset-x-0 flex flex-col items-center gap-2 z-50 pointer-events-none px-4';
    return c;
}

/** Non-blocking toast notification. type: info | success | warning | error */
export function showToast(message, type = 'info') {
    const colors = {
        info: 'bg-slate-900 text-white dark:bg-white dark:text-slate-900',
        success: 'bg-emerald-600 text-white',
        warning: 'bg-amber-500 text-white',
        error: 'bg-rose-600 text-white',
    };
    const toast = document.createElement('div');
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.className = `pointer-events-auto max-w-md px-4 py-3 rounded-xl shadow-lg text-sm font-medium transition-all duration-300 translate-y-2 opacity-0 ${colors[type] || colors.info}`;
    toast.textContent = message;
    toastContainer().appendChild(toast);
    requestAnimationFrame(() => toast.classList.remove('translate-y-2', 'opacity-0'));
    setTimeout(() => {
        toast.classList.add('opacity-0');
        setTimeout(() => toast.remove(), 300);
    }, type === 'error' ? TOAST_DURATION_MS + 2500 : TOAST_DURATION_MS);
}

export async function copyToClipboard(text, successMsg = 'Copied to clipboard!') {
    try {
        await navigator.clipboard.writeText(text);
        showToast(successMsg, 'success');
    } catch {
        // Fallback for insecure origins where the async clipboard API is unavailable.
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        showToast(ok ? successMsg : 'Copy failed – select the text and press Ctrl+C', ok ? 'success' : 'warning');
    }
}

export function setVisible(el, visible, displayClass = 'flex') {
    if (!el) return;
    el.classList.toggle('hidden', !visible);
    el.classList.toggle(displayClass, visible);
}

/** Explains why the mic is blocked on non-https addresses (e.g. http://192.168.x.x:8000). */
export function insecureContextMessage() {
    return `The microphone is blocked on ${location.origin || location.protocol} because it is not https. `
        + 'On this computer use http://localhost:8000. On another PC in your network, open '
        + 'chrome://flags/#unsafely-treat-insecure-origin-as-secure (edge://flags/... in Edge), enable it, add '
        + `${location.origin}, and relaunch. Or put the app on an https website (e.g. Netlify Drop).`;
}
