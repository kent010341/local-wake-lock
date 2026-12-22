/** Supported locale folders. */
export const LOCALES = ['en', 'zh'];
/** Locale used when nothing else matches. */
export const DEFAULT_LOCALE = 'en';
/** localStorage key holding the locale chosen with the language link. */
export const STORAGE_KEY = 'wake-lock-locale';

/** Strings rendered by scripts; static page text lives in each locale's HTML. */
export const messages = {
    en: {
        'title.visible': 'Screen Wake Lock',
        'title.hidden': 'Inactive — Screen Wake Lock',
        'status.active': 'Wake lock active',
        'status.requesting': 'Requesting wake lock…',
        'status.waiting': 'Retrying…',
        'status.hidden': 'Wake lock paused',
        'status.ended': 'Timer ended',
        'status.done': 'Job done — screen can sleep',
        'status.error': 'Wake lock request failed',
        'status.unsupported': 'Wake Lock API not supported',
        'status.pip': 'Always-on-top window running',
        'status.popup': 'Pop-up window running',
        'timer.noLimit': 'No time limit',
        'timer.ended': 'Timer ended',
        'timer.endsAt': 'Awake until {time}',
        'timer.done': 'Stopped by the done signal',
        'signal.connecting': 'Done signal: connecting…',
        'signal.connected': 'Done signal: listening',
        'signal.waiting': 'Done signal: listening, {n} pending',
        'signal.disconnected': 'Done signal: server offline, retrying…',
        'error.range': 'Use whole hours (0–168) and minutes (0–59).',
        'error.min': 'Set at least one minute.',
        'pending.noLimit': 'Press ✓ to start the timer.',
        'pending.changes': 'Changes not applied.',
        'remaining.hours': '{h}h {m}m remaining',
        'remaining.minutes': '{m}m {s}s remaining'
    },
    zh: {
        'title.visible': '螢幕喚醒鎖定',
        'title.hidden': '未啟用 — 螢幕喚醒鎖定',
        'status.active': 'Wake lock 已啟用',
        'status.requesting': '正在要求 wake lock…',
        'status.waiting': '重試中…',
        'status.hidden': 'Wake lock 已暫停',
        'status.ended': '計時結束',
        'status.done': '工作已完成，螢幕可以休眠了',
        'status.error': 'Wake lock 要求失敗',
        'status.unsupported': '不支援 Wake Lock API',
        'status.pip': '置頂視窗執行中',
        'status.popup': '彈出視窗執行中',
        'timer.noLimit': '沒有時間限制',
        'timer.ended': '計時結束',
        'timer.endsAt': '保持喚醒到 {time}',
        'timer.done': '已依完成訊號停止',
        'signal.connecting': '完成訊號：連線中…',
        'signal.connected': '完成訊號：監聽中',
        'signal.waiting': '完成訊號：監聽中，等待 {n} 個工作',
        'signal.disconnected': '完成訊號：server 離線，重試中…',
        'error.range': '小時請填 0–168 的整數，分鐘請填 0–59 的整數。',
        'error.min': '請至少設定一分鐘。',
        'pending.noLimit': '按 ✓ 才會開始計時。',
        'pending.changes': '變更尚未套用。',
        'remaining.hours': '剩下 {h} 小時 {m} 分鐘',
        'remaining.minutes': '剩下 {m} 分鐘 {s} 秒'
    }
};

/**
 * Map a BCP 47 tag to a supported locale.
 * @param {string} tag Language tag such as `zh-TW`.
 * @returns {string|null} Supported locale or null.
 */
function matchLocale(tag) {
    /** Primary language subtag. */
    const primary = String(tag).toLowerCase().split('-')[0];
    return LOCALES.includes(primary) ? primary : null;
}

/**
 * Choose the locale for the root redirect.
 * @param {readonly string[]} languages Browser preferences, most preferred first.
 * @param {string|null} [stored] Locale remembered from the language link.
 * @returns {string} Supported locale.
 */
export function pickLocale(languages, stored = null) {
    if (LOCALES.includes(stored)) {
        return stored;
    }
    for (const tag of languages ?? []) {
        /** Supported match for this preference. */
        const locale = matchLocale(tag);
        if (locale) {
            return locale;
        }
    }
    return DEFAULT_LOCALE;
}

/**
 * Build the URL of a page in another locale folder, keeping query and hash.
 * Works from the root (`/`) and from inside a locale folder (`/en/`).
 * @param {string} href Current page URL.
 * @param {string} locale Target locale.
 * @param {string} [page] Page file name; the folder index when omitted.
 * @returns {string} Destination URL.
 */
export function localeUrl(href, locale, page = '') {
    /** Current location. */
    const current = new URL(href);
    /** Directory segments of the current path. */
    const segments = current.pathname.split('/').slice(0, -1);
    if (LOCALES.includes(segments.at(-1))) {
        segments.pop();
    }
    /** Destination with the original query and hash. */
    const url = new URL(segments.join('/') + '/' + locale + '/' + page, current.origin);
    url.search = current.search;
    url.hash = current.hash;
    return url.href;
}

/**
 * Locale of the current document.
 * @returns {string} Supported locale.
 */
function currentLocale() {
    return matchLocale(document.documentElement.lang) ?? DEFAULT_LOCALE;
}

/**
 * Translate a script-rendered string.
 * @param {string} key Message key.
 * @param {Record<string, string|number>} [vars] `{name}` replacements.
 * @returns {string} Localized text, English when missing.
 */
export function t(key, vars = {}) {
    /** Template in the current locale or English. */
    const template = messages[currentLocale()][key] ?? messages[DEFAULT_LOCALE][key] ?? key;
    return template.replace(/\{(\w+)\}/g, (match, name) => name in vars ? String(vars[name]) : match);
}

/**
 * Read the remembered locale.
 * @returns {string|null} Stored locale, or null when unavailable.
 */
function readStoredLocale() {
    try {
        return localStorage.getItem(STORAGE_KEY);
    } catch {
        return null;
    }
}

/**
 * Root pages: go to the chosen locale's copy of `page`.
 * @param {string} [page] Page file name; the folder index when omitted.
 */
export function redirectToLocale(page = '') {
    /** Locale from stored choice, then browser preferences. */
    const locale = pickLocale(navigator.languages ?? [navigator.language], readStoredLocale());
    window.location.replace(localeUrl(window.location.href, locale, page));
}

/** Point `#lang-switch` at the same page in its locale, keeping the session, and remember the choice. */
export function setupLanguageSwitch() {
    /** Plain text language link. */
    const link = document.getElementById('lang-switch');
    if (!link) {
        return;
    }
    /** Locale the link leads to. */
    const target = link.dataset.locale;
    /** Refresh the destination so the latest `?session` is kept. */
    const update = () => {
        link.href = localeUrl(window.location.href, target);
    };
    update();
    link.addEventListener('click', () => {
        update();
        try {
            localStorage.setItem(STORAGE_KEY, target);
        } catch (error) {
            console.debug('[Local Wake Lock] Cannot remember language.', error);
        }
    });
}
