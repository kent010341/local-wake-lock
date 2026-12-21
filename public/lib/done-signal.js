/** Server-sent events endpoint of the server that also serves this page. */
export const EVENTS_PATH = '/events';
/** `EventSource.CLOSED`: the browser gave up, so this module reconnects itself. */
const CLOSED = 2;
/** Delay before replacing a stream the browser closed for good. */
const RECONNECT_MS = 5000;

/**
 * Listen for the local done signal whenever the session is not already done.
 * A signal sets `done` in the shared session, which stops the lock in every window. Only a job
 * that finished while this page was keeping the screen awake counts: the signal's `at` must not
 * be earlier than when this document started listening or the session last resumed
 * (`resumedAt`), whichever is later. So a server still holding an earlier done state, or
 * replaying a signal already resumed from, does not stop a fresh page; a job that finished
 * while the page was loading or disconnected still does. A signal without `at` always counts.
 * The server runs on this machine, so both sides share one clock.
 * The connection state is only reported: `idle` (session done, or no EventSource),
 * `connecting`, `connected`, or `disconnected` (retrying).
 * @param {{getSettings: Function, apply: Function, subscribe: Function}} session Shared session.
 * @param {Function} [onState] Called with the connection state whenever it changes.
 */
export function setupDoneSignal(session, onState = () => {}) {
    /** Open event stream. */
    let source = null;
    /** Pending replacement of a stream the browser closed. */
    let reconnectTimer = null;
    /** Last reported connection state. */
    let state = null;
    /** When this document started keeping the screen awake and listening. */
    const startedAt = Date.now();

    /** @param {string} next Connection state to report. */
    function report(next) {
        if (next !== state) {
            state = next;
            onState(next);
        }
    }

    /** Close the stream and cancel a pending reconnect. */
    function close() {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
        source?.close();
        source = null;
    }

    /**
     * Apply a done signal once.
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
        if (data?.done !== true) {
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
        reconnectTimer = null;
        /** Stream owned by this connection attempt. */
        const own = new EventSource(EVENTS_PATH);
        source = own;
        own.addEventListener('open', () => {
            if (source === own) {
                report('connected');
            }
        });
        own.addEventListener('done', onMessage);
        own.addEventListener('status', onMessage);
        own.addEventListener('error', () => {
            if (source !== own) {
                return;
            }
            report('disconnected');
            // Otherwise the browser is already reconnecting this stream.
            if (own.readyState === CLOSED) {
                source = null;
                reconnectTimer = window.setTimeout(connect, RECONNECT_MS);
            }
        });
    }

    session.subscribe(settings => {
        if (settings.done === true || typeof EventSource !== 'function') {
            close();
            report('idle');
        } else if (!source && reconnectTimer === null) {
            report('connecting');
            connect();
        }
    });
}
