/** Server-sent events endpoint of the server that also serves this page. */
export const EVENTS_PATH = '/events';
/** `EventSource.CLOSED`: the browser gave up, so this module reconnects itself. */
const CLOSED = 2;
/** Delay before replacing a stream the browser closed for good. */
const RECONNECT_MS = 5000;

/**
 * Listen for the local done signal, also while the session is done.
 * A signal sets `done` in the shared session, which stops the lock in every window. Only a job
 * that finished while this page was keeping the screen awake counts: the signal's `at` must not
 * be earlier than when this document started listening or the session last resumed
 * (`resumedAt`), whichever is later. So a server still holding an earlier done state, or
 * replaying a signal already resumed from, does not stop a fresh page; a job that finished
 * while the page was loading or disconnected still does. A signal without `at` always counts.
 * The server runs on this machine, so both sides share one clock.
 * While tickets are out, a done session resumes by itself. That keeps `resumedAt` unchanged: the
 * ticket may already have been returned by the time this runs, and that done signal must count.
 * The connection state is only reported: `idle` (no EventSource), `connecting`, `connected`, or
 * `disconnected` (retrying).
 * @param {{getSettings: Function, apply: Function, subscribe: Function}} session Shared session.
 * @param {Function} [onState] Called with the connection state and the number of tickets not
 *   returned yet (0 unless connected) whenever either changes.
 */
export function setupDoneSignal(session, onState = () => {}) {
    /** Last reported connection state. */
    let state = null;
    /** Last reported number of tickets not returned yet. */
    let waiting = 0;
    /** When this document started keeping the screen awake and listening. */
    const startedAt = Date.now();

    /**
     * @param {string} next Connection state to report.
     * @param {number} [count] Tickets not returned yet.
     */
    function report(next, count = 0) {
        if (next !== state || count !== waiting) {
            state = next;
            waiting = count;
            onState(next, count);
        }
    }

    /**
     * Apply a done signal once, or resume a done session while tickets are out.
     * @param {MessageEvent} event `done` or `status` event.
     */
    function onMessage(event) {
        /** Event payload. */
        let data;
        try {
            data = JSON.parse(event.data);
        } catch {
            return;
        }
        /** Tickets not returned yet. */
        const count = Array.isArray(data?.tickets) ? data.tickets.length : 0;
        report('connected', count);
        if (data?.done !== true) {
            /** Settings that a new ticket may resume. */
            const stopped = session.getSettings();
            if (count > 0 && stopped.done === true) {
                session.apply({ ...stopped, done: false });
            }
            return;
        }
        /** When the job finished, if the server says. */
        const at = Number.isSafeInteger(data.at) ? data.at : null;
        /** Latest shared settings. */
        const current = session.getSettings();
        /** Earliest finish time that belongs to this keep-awake period. */
        const since = Math.max(startedAt, current.resumedAt ?? 0);
        if (current.done === true || (at !== null && at < since)) {
            return;
        }
        session.apply({ ...current, done: true });
    }

    /** Open a new stream. */
    function connect() {
        /** Stream owned by this connection attempt. */
        const source = new EventSource(EVENTS_PATH);
        source.addEventListener('open', () => report('connected'));
        source.addEventListener('done', onMessage);
        source.addEventListener('status', onMessage);
        source.addEventListener('error', () => {
            report('disconnected');
            // Otherwise the browser is already reconnecting this stream.
            if (source.readyState === CLOSED) {
                window.setTimeout(connect, RECONNECT_MS);
            }
        });
    }

    if (typeof EventSource !== 'function') {
        report('idle');
        return;
    }
    report('connecting');
    connect();
}
