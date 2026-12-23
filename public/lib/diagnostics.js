/** Storage key prefix; one entry per page load. */
const PREFIX = 'wake-lock:log:';
/** Page loads kept, so a reload does not lose the log of the page before it. */
const MAX_LOGS = 12;
/** Events kept per page load. */
const MAX_EVENTS = 500;
/** Interval of the check for changes that arrived without an event. */
const CHECK_MS = 1000;
/** Browsers slow hidden timers to one per minute; a longer gap means sleep or a frozen page. */
const GAP_MS = 90 * 1000;

/** @returns {string[]} Log keys, oldest first. */
function logKeys() {
    return Object.keys(localStorage).filter(key => key.startsWith(PREFIX)).sort();
}

/**
 * Record what the browser reports about visibility and wake lock requests, to trace a full page
 * that stays "paused" while visible. It only observes: it never requests, releases or retries.
 * `wakeLockLog()` in the browser console returns the logs of the latest page loads as text.
 * Call before the wake controller starts, or its first request is missed.
 * @param {string} page Page name shown in the log.
 * @returns {(event: string) => void} Record an event together with the current page state.
 */
export function setupDiagnostics(page) {
    /** Storage key of this page load; the time prefix sorts it, the suffix keeps it unique. */
    const key = PREFIX + Date.now() + ':' + page + ':' + Math.random().toString(36).slice(2, 6);
    /** Recorded lines. */
    const lines = [];
    /** Visibility last seen by an event or a check. */
    let visibility = document.visibilityState;
    /** Focus last seen by a check. */
    let focused = document.hasFocus();
    /** Time of the last check. */
    let checkedAt = Date.now();
    /** Request number, to match a result to its request. */
    let requests = 0;

    /** @param {string} event Event description. */
    function record(event) {
        lines.push(`${new Date().toISOString()} ${event} [${document.visibilityState}` +
            `${document.hasFocus() ? ', focus' : ''}, "${document.title}"]`);
        if (lines.length > MAX_EVENTS) {
            lines.shift();
        }
        try {
            localStorage.setItem(key, JSON.stringify(lines));
        } catch {
            // Storage is unavailable or full: this page load is still readable from memory.
        }
    }

    window.wakeLockLog = () => {
        /** Logs by key; this page load comes from memory. */
        const logs = new Map();
        try {
            for (const stored of logKeys()) {
                logs.set(stored, JSON.parse(localStorage.getItem(stored)));
            }
        } catch {
            // Storage is unavailable.
        }
        logs.set(key, lines);
        return [...logs].map(([name, entries]) =>
            `== ${name}${name === key ? ' (this page)' : ''}\n${entries.join('\n')}`).join('\n\n');
    };

    try {
        for (const old of logKeys().slice(0, -(MAX_LOGS - 1))) {
            localStorage.removeItem(old);
        }
    } catch {
        // Storage is unavailable.
    }

    document.addEventListener('visibilitychange', () => {
        visibility = document.visibilityState;
        record('visibilitychange');
    });
    for (const type of ['freeze', 'resume']) {
        document.addEventListener(type, () => record(type));
    }
    for (const type of ['focus', 'blur', 'pageshow', 'pagehide']) {
        window.addEventListener(type, () => record(type));
    }

    window.setInterval(() => {
        /** Time since the previous check. */
        const gap = Date.now() - checkedAt;
        checkedAt = Date.now();
        if (gap > GAP_MS) {
            record(`timers stopped for ${Math.round(gap / 1000)}s`);
        }
        if (document.visibilityState !== visibility) {
            visibility = document.visibilityState;
            record('visibility changed WITHOUT an event');
        }
        if (document.hasFocus() !== focused) {
            focused = document.hasFocus();
            if (focused && visibility !== 'visible') {
                record('focused while NOT visible');
            }
        }
    }, CHECK_MS);

    if ('wakeLock' in navigator) {
        /** Browser implementation. */
        const request = navigator.wakeLock.request;
        navigator.wakeLock.request = function (...args) {
            requests += 1;
            /** Number of this request. */
            const id = requests;
            record(`request #${id}`);
            /** Unchanged browser result, returned to the caller. */
            const result = request.apply(this, args);
            result.then(sentinel => {
                record(`request #${id} ok`);
                sentinel.addEventListener('release', () => record(`lock #${id} released`));
            }, error => record(`request #${id} failed: ${error?.name}`));
            return result;
        };
    }
    record('start');
    return record;
}
