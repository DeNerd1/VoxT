/**
 * Static app configuration.
 * `code` is the BCP-47 tag used for speech; `short` is the code sent to translation APIs.
 */
export const LANGUAGES = [
    { code: 'en-US', short: 'en', name: 'English', flag: '🇺🇸' },
    { code: 'fr-FR', short: 'fr', name: 'French', flag: '🇫🇷' },
    { code: 'es-ES', short: 'es', name: 'Spanish', flag: '🇪🇸' },
    { code: 'de-DE', short: 'de', name: 'German', flag: '🇩🇪' },
    { code: 'it-IT', short: 'it', name: 'Italian', flag: '🇮🇹' },
    { code: 'sv-SE', short: 'sv', name: 'Swedish', flag: '🇸🇪' },
    { code: 'pt-PT', short: 'pt', name: 'Portuguese', flag: '🇵🇹' },
    { code: 'nl-NL', short: 'nl', name: 'Dutch', flag: '🇳🇱' },
    { code: 'ja-JP', short: 'ja', name: 'Japanese', flag: '🇯🇵' },
    { code: 'ko-KR', short: 'ko', name: 'Korean', flag: '🇰🇷' },
    { code: 'zh-CN', short: 'zh-CN', name: 'Chinese (Mandarin)', flag: '🇨🇳' },
    { code: 'ar-SA', short: 'ar', name: 'Arabic', flag: '🇸🇦', rtl: true },
    { code: 'hi-IN', short: 'hi', name: 'Hindi', flag: '🇮🇳' },
    { code: 'pl-PL', short: 'pl', name: 'Polish', flag: '🇵🇱' },
    { code: 'tr-TR', short: 'tr', name: 'Turkish', flag: '🇹🇷' },
];

export const DEFAULT_SOURCE_LANG = 'en-US';
export const DEFAULT_TARGET_LANG = 'sv-SE';

export const GEMINI_MODEL = 'gemini-3-flash-preview';
export const GEMINI_ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

export const STORAGE_KEYS = {
    geminiKey: 'voxtranslate_gemini_key',
    history: 'voxtranslate_history',
    sourceLang: 'voxtranslate_source_lang',
    targetLang: 'voxtranslate_target_lang',
    callName: 'voxtranslate_call_name',
    callLang: 'voxtranslate_call_lang',
};

export const HISTORY_LIMIT = 20;
export const SILENCE_TIMEOUT_MS = 2200;
export const TOAST_DURATION_MS = 3500;

/** One sample phrase per language (used when the mic is unavailable). */
export const SAMPLE_PHRASES = {
    'en-US': 'Hello! Could you tell me where the nearest train station is, please?',
    'fr-FR': 'Bonjour ! Pouvez-vous me dire où se trouve la gare la plus proche ?',
    'es-ES': '¡Hola! ¿Podría decirme dónde está la estación de tren más cercana?',
    'de-DE': 'Hallo! Könnten Sie mir bitte sagen, wo der nächste Bahnhof ist?',
    'it-IT': 'Ciao! Potresti dirmi dov’è la stazione ferroviaria più vicina?',
    'sv-SE': 'Hej! Kan du berätta var närmaste tågstation ligger, tack?',
    'pt-PT': 'Olá! Pode dizer-me onde fica a estação de comboios mais próxima, por favor?',
    'nl-NL': 'Hallo! Kunt u mij vertellen waar het dichtstbijzijnde treinstation is?',
    'ja-JP': 'こんにちは！一番近い駅はどこか教えていただけますか？',
    'ko-KR': '안녕하세요! 가장 가까운 기차역이 어디인지 알려주시겠어요?',
    'zh-CN': '你好！请问最近的火车站在哪里？',
    'ar-SA': 'مرحبًا! هل يمكنك أن تخبرني أين تقع أقرب محطة قطار من فضلك؟',
    'hi-IN': 'नमस्ते! क्या आप मुझे बता सकते हैं कि सबसे नज़दीकी रेलवे स्टेशन कहाँ है?',
    'pl-PL': 'Cześć! Czy możesz mi powiedzieć, gdzie jest najbliższa stacja kolejowa?',
    'tr-TR': 'Merhaba! En yakın tren istasyonunun nerede olduğunu söyleyebilir misiniz?',
};

export function findLanguage(code) {
    return LANGUAGES.find(l => l.code === code) || null;
}
