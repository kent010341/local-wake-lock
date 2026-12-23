import { createWakeController } from '@wake-lock/wake-controller.js';
import { createSession } from '@wake-lock/session.js';
import { renderStatus } from '@wake-lock/status-view.js';
import { isPipMini, setupFullPageLink } from '@wake-lock/window-navigation.js';
import { t } from '@wake-lock/i18n.js';
import { setupDoneSignal } from '@wake-lock/done-signal.js';
import { setupDiagnostics } from '@wake-lock/diagnostics.js';

/** Records an event in the diagnostic log. */
const record = setupDiagnostics(isPipMini(window.location.href) ? 'pip' : 'popup');
/** Shared applied settings retained independently of the opener. */
const session = createSession();
/** Latest applied absolute deadline. */
let deadline = null;
/** Whether a done signal stopped the session. */
let done = false;
/** Read-only remaining-time summary. */
const summary = document.getElementById('schedule-info');
/** Document-local acquisition controller. */
const controller = createWakeController(state => {
    record('state ' + state);
    renderStatus(state);
}, updateSummary,
    { visible: t('title.visible'), hidden: t('title.hidden') });

/** Show remaining time without extending the shared deadline. */
function updateSummary() {
    if (done) {
        summary.textContent = t('timer.done');
    } else if (deadline === null) {
        summary.textContent = t('timer.noLimit');
    } else if (Date.now() >= deadline) {
        summary.textContent = t('timer.ended');
    } else {
        /** Rounded-up seconds avoid displaying zero before expiry. */
        const seconds = Math.ceil((deadline - Date.now()) / 1000);
        /** Remaining hours, including multi-day schedules. */
        const hours = Math.floor(seconds / 3600);
        /** Remaining minute component. */
        const minutes = Math.floor(seconds % 3600 / 60);
        /** Remaining second component. */
        const remainder = seconds % 60;
        summary.textContent = hours > 0
            ? t('remaining.hours', { h: hours, m: minutes })
            : t('remaining.minutes', { m: minutes, s: remainder });
    }
}

session.subscribe(settings => {
    done = settings.done === true;
    deadline = settings.deadline;
    updateSummary();
    controller.setDone(settings.done === true);
    controller.setDeadline(deadline);
});
// Listens on its own too, so a done signal still arrives after the full page closes.
setupDoneSignal(session);
window.setInterval(updateSummary, 1000);
setupFullPageLink(session);
// Picture-in-Picture stays on top, so it cannot be covered.
document.getElementById('cover-hint').hidden = isPipMini(window.location.href);
controller.start();
