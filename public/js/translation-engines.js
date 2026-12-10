import { GEMINI_ENDPOINT, STORAGE_KEYS, findLanguage } from './config.js';
import { storageGet } from './storage.js';

/**
 * Translate text between two language codes (e.g. 'en-US' → 'sv-SE').
 * Uses Gemini when an API key is saved, otherwise free public engines.
 */
export async function translate(text, fromCode, toCode) {
    const clean = String(text || '').trim();
    if (!clean || fromCode === toCode) return clean;

    const src = findLanguage(fromCode);
    const tgt = findLanguage(toCode);
    if (!src || !tgt) throw new Error(`Unsupported language: ${fromCode} → ${toCode}`);

    const apiKey = storageGet(STORAGE_KEYS.geminiKey, '').trim();
    if (apiKey) {
        try {
            return await translateWithGemini(clean, src, tgt, apiKey);
        } catch (err) {
            console.warn('Gemini translation unavailable, using public engine:', err);
        }
    }
    return translateWithPublicFallback(clean, src.short, tgt.short);
}

/** Translate with Google Gemini (used when the user has configured an API key). */
export async function translateWithGemini(text, srcLang, tgtLang, apiKey) {
    const systemPrompt = `You are a real-time professional voice translator. Translate the user's spoken or written text from ${srcLang.name} (${srcLang.code}) into natural, idiomatic, conversational ${tgtLang.name} (${tgtLang.code}). Return ONLY the translated text without quotation marks, explanations, phonetic guides, or extra commentary.`;

    const payload = {
        contents: [{ role: 'user', parts: [{ text }] }],
        systemInstruction: { parts: [{ text: systemPrompt }] },
    };

    const result = await postJsonWithBackoff(GEMINI_ENDPOINT, payload, {
        // Send the key as a header instead of in the URL so it doesn't end up in logs/history.
        'x-goog-api-key': apiKey,
    });

    const translated = (result?.candidates?.[0]?.content?.parts || [])
        .filter(p => typeof p.text === 'string' && !p.thought)
        .map(p => p.text)
        .join('')
        .trim();

    if (!translated) throw new Error('Empty translation response');
    return translated;
}

/** Keyless public translation (Google GTX endpoint, then MyMemory). */
export async function translateWithPublicFallback(text, sourceShort, targetShort) {
    try {
        return await translateWithGtx(text, sourceShort, targetShort);
    } catch (e) {
        console.warn('GTX translation failed, trying MyMemory...', e);
    }
    return translateWithMyMemory(text, sourceShort, targetShort);
}

async function translateWithGtx(text, sl, tl) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`GTX HTTP ${res.status}`);

    const data = await res.json();
    if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('Unexpected GTX response');

    const combined = data[0].map(segment => (Array.isArray(segment) && segment[0]) || '').join('').trim();
    if (!combined) throw new Error('Empty GTX response');
    return combined;
}

async function translateWithMyMemory(text, sl, tl) {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(sl)}|${encodeURIComponent(tl)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`MyMemory HTTP ${res.status}`);

    const data = await res.json();
    // MyMemory answers HTTP 200 even for errors (quota, bad lang pair) and puts the
    // error message in translatedText, so check responseStatus too.
    const status = Number(data?.responseStatus);
    const translated = data?.responseData?.translatedText?.trim();
    if (status !== 200 || !translated) {
        throw new Error(`MyMemory error: ${data?.responseDetails || status || 'empty response'}`);
    }
    return translated;
}

async function postJsonWithBackoff(url, payload, headers = {}, maxRetries = 2) {
    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify(payload),
            });
            if (!response.ok) {
                // Retry only on rate limits / server errors.
                const retryable = response.status === 429 || response.status >= 500;
                const err = new Error(`HTTP ${response.status}`);
                if (!retryable) throw Object.assign(err, { fatal: true });
                throw err;
            }
            return await response.json();
        } catch (err) {
            lastError = err;
            if (err.fatal || attempt === maxRetries) break;
            await new Promise(r => setTimeout(r, 600 * 2 ** attempt));
        }
    }
    throw lastError;
}
