/**
 * Create a same-origin page URL preserving the session identity.
 * @param {string} page Sibling HTML resource.
 * @param {string} id Shared session identity.
 * @returns {URL} Navigation destination.
 */
function pageUrl(page, id) {
    /** Destination resolved relative to the current deployment directory. */
    const url = new URL(page, window.location.href);
    url.searchParams.set('session', id);
    return url;
}

/**
 * Mini window features. A huge `top` makes the browser clamp the window to the bottom of the
 * screen it chooses (Firefox: primary screen; Chrome/Edge: the opener's screen), so the window
 * lands bottom-left without knowing any screen size.
 */
const MINI_FEATURES = 'popup,width=280,height=240,left=0,top=99999';

/**
 * Whether the URL asks to open the mini window on load (`?popup`, any value).
 * @param {string} href Current page URL.
 * @returns {boolean} Auto-open requested.
 */
export function isPopupRequested(href) {
    return new URL(href).searchParams.has('popup');
}

/** Requested Document Picture-in-Picture size; matches the popup. */
const PIP_SIZE = { width: 280, height: 240 };

/**
 * Whether the mini page runs inside the Picture-in-Picture window (`?pip`, any value).
 * @param {string} href Current page URL.
 * @returns {boolean} Running as the always-on-top mini window.
 */
export function isPipMini(href) {
    return new URL(href).searchParams.has('pip');
}

/**
 * Whether this document can open an always-on-top Document Picture-in-Picture window.
 * Support is limited (desktop Chromium only), so every check must pass and any error means no.
 * @returns {boolean} Picture-in-Picture can be requested from here.
 */
export function supportsDocumentPip() {
    try {
        return 'documentPictureInPicture' in window &&
            typeof window.documentPictureInPicture?.requestWindow === 'function' &&
            window.isSecureContext === true &&
            window.top === window;
    } catch {
        return false;
    }
}

/**
 * Connect the pop-up and always-on-top buttons (and optional ?popup auto-open).
 * At most one mini window is open per page: once the requested kind is open, the other closes.
 * If Picture-in-Picture fails, the pop-up opens instead.
 * @param {{id: string}} session Shared session identity.
 * @param {Function} [onMiniChange] Called with `'pip'`, `'popup'`, or null whenever the open mini window changes.
 */
export function setupMiniButtons(session, onMiniChange = () => {}) {
    /** Pop-up mini window opened from this full page. */
    let popupWindow = null;
    /** Picture-in-Picture mini window opened from this full page. */
    let pipWindow = null;
    /** Whether a Picture-in-Picture request is in flight. */
    let pipPending = false;
    /** Opens the always-on-top window. */
    const pipButton = document.getElementById('open-pip');
    /** Pop-up failure feedback separate from wake lock and timer feedback. */
    const notice = document.getElementById('popup-notice');
    /** Tells the user this page can be closed while the pop-up runs. */
    const hint = document.getElementById('close-hint');
    /** Tells the user to keep this page, which owns the Picture-in-Picture window. */
    const pipHint = document.getElementById('pip-hint');
    /** "Keep this page visible" instruction; not true while a mini window holds the lock. */
    const visibleHint = document.getElementById('visible-hint');

    /** Show the hint matching the open mini window and report it. */
    function sync() {
        /** Kind of the open mini window. */
        const kind = pipWindow ? 'pip' : popupWindow ? 'popup' : null;
        pipHint.hidden = kind !== 'pip';
        hint.hidden = kind !== 'popup';
        visibleHint.hidden = kind !== null;
        onMiniChange(kind);
    }

    /**
     * Notice when the user closes the pop-up.
     * @param {Window} popup Watched window; ignored once replaced.
     */
    function watchPopup(popup) {
        if (popupWindow !== popup) {
            return;
        }
        if (popup.closed) {
            popupWindow = null;
            sync();
        } else {
            window.setTimeout(() => watchPopup(popup), 1000);
        }
    }

    /** Open or focus the pop-up, then close the always-on-top window. */
    function openPopup() {
        notice.hidden = true;
        try {
            if (!popupWindow || popupWindow.closed) {
                popupWindow = window.open(pageUrl('mini.html', session.id),
                    'wake-lock-mini-' + session.id, MINI_FEATURES);
                if (popupWindow) {
                    /** Window to watch. */
                    const opened = popupWindow;
                    window.setTimeout(() => watchPopup(opened), 1000);
                }
            }
            popupWindow?.focus();
        } catch (error) {
            console.debug('[Local Wake Lock] Cannot open pop-up window.', error);
        }
        if (popupWindow) {
            /** Replaced window; cleared first so its `pagehide` is ignored. */
            const replaced = pipWindow;
            pipWindow = null;
            replaced?.close();
        } else {
            notice.hidden = false;
        }
        sync();
    }

    /**
     * Open the mini page in a Picture-in-Picture window, then close the pop-up.
     * Falls back to the pop-up on any failure.
     * @returns {Promise<void>} Completion.
     */
    async function openPip() {
        if (pipPending || (pipWindow && !pipWindow.closed)) {
            return;
        }
        pipPending = true;
        /** Window being set up; closed again if setup fails. */
        let pip = null;
        try {
            pip = await window.documentPictureInPicture.requestWindow(PIP_SIZE);
            /** Mini page URL marked as running in Picture-in-Picture. */
            const url = pageUrl('mini.html', session.id);
            url.searchParams.set('pip', '');
            /** Same-origin frame reusing the mini page and its own wake lock. */
            const frame = pip.document.createElement('iframe');
            frame.src = url.href;
            frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
            pip.document.documentElement.style.height = '100%';
            pip.document.body.style.cssText = 'height:100%;margin:0';
            pip.document.body.append(frame);
        } catch (error) {
            console.debug('[Local Wake Lock] Cannot open picture-in-picture window.', error);
            try {
                pip?.close();
            } catch {
                // Already closed.
            }
            openPopup();
            return;
        } finally {
            pipPending = false;
        }
        pipWindow = pip;
        notice.hidden = true;
        /** Replaced window; cleared first so its watcher stops. */
        const replaced = popupWindow;
        popupWindow = null;
        replaced?.close();
        sync();
        pip.addEventListener('pagehide', () => {
            if (pipWindow === pip) {
                pipWindow = null;
                sync();
            }
        }, { once: true });
    }

    document.getElementById('open-popup').addEventListener('click', openPopup);
    pipButton.addEventListener('click', openPip);
    pipButton.disabled = !supportsDocumentPip();
    document.getElementById('pip-unsupported').hidden = !pipButton.disabled;
    // Auto-open has no user gesture, which Picture-in-Picture requires.
    if (isPopupRequested(window.location.href)) {
        openPopup();
    }
}

/**
 * Return to the original full page or open a replacement in the same session.
 * @param {{id: string}} session Shared session identity.
 */
export function setupFullPageLink(session) {
    /** Accessible native link also works if JavaScript navigation is blocked. */
    const link = document.getElementById('open-full');
    link.href = pageUrl('index.html', session.id).href;
    link.addEventListener('click', event => {
        try {
            /** Page that opened the popup, or the one owning the Picture-in-Picture window around this frame. */
            const original = window.opener ?? (window.top !== window ? window.top?.opener : null);
            if (original && !original.closed &&
                original.location.origin === window.location.origin &&
                new URL(original.location.href).searchParams.get('session') === session.id) {
                original.focus();
                event.preventDefault();
            }
        } catch (error) {
            console.debug('[Local Wake Lock] Original page unavailable.', error);
        }
    });
}
