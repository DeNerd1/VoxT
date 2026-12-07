/** localStorage wrappers that never throw (private mode, blocked storage, etc.). */

export function storageGet(key, fallback = '') {
    try {
        const v = localStorage.getItem(key);
        return v === null ? fallback : v;
    } catch {
        return fallback;
    }
}

export function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
}

export function storageRemove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
}

export function storageGetJson(key, fallback) {
    try {
        const v = storageGet(key, '');
        return v ? JSON.parse(v) : fallback;
    } catch {
        return fallback;
    }
}

export function storageSetJson(key, value) {
    storageSet(key, JSON.stringify(value));
}
