import { createWakeController } from '@wake-lock/wake-controller.js';
import { createSession } from '@wake-lock/session.js';
import { renderStatus } from '@wake-lock/status-view.js';
import { setupMiniButtons } from '@wake-lock/window-navigation.js';
import { setupLanguageSwitch, t } from '@wake-lock/i18n.js';
import { setupDoneSignal } from '@wake-lock/done-signal.js';
import { setupDiagnostics } from '@wake-lock/diagnostics.js';

/** Collapsible timer editor. */
const timerSettings = document.getElementById('timer-settings');
/** Timer application form. */
const scheduleForm = document.getElementById('schedule-form');
/** Draft hours input. */
const hoursInput = document.getElementById('duration-hours');
/** Draft minutes input. */
const minutesInput = document.getElementById('duration-minutes');
/** Apply timer action. */
const applyButton = document.getElementById('apply-schedule');
/** Cancel timer action. */
const cancelButton = document.getElementById('cancel-schedule');
/** Conditional cancellation control. */
const cancelControl = document.getElementById('cancel-control');
/** Applied timer summary. */
const scheduleInfo = document.getElementById('schedule-info');
/** Unapplied draft notice. */
const pendingNotice = document.getElementById('schedule-pending');
/** Unapplied draft explanation. */
const pendingText = document.getElementById('pending-text');
/** Validation error notice. */
const errorNotice = document.getElementById('schedule-error');
/** Validation error explanation. */
const errorText = document.getElementById('error-text');

/** Records an event in the diagnostic log. */
const record = setupDiagnostics('full');
/** Shared session settings. */
const session = createSession();
/** Applied absolute deadline. */
let scheduledEndTime = session.getSettings().deadline;
/** Applied editor duration. */
let appliedDuration = session.getSettings().duration;
/** Whether the editor was visited or changed. */
let draftTouched = false;
/** Latest state of this document's own lock. */
let wakeState = 'requesting';
/** Open mini window kind (`pip` or `popup`), or null. */
let miniKind = null;
/** Whether a done signal stopped the session. */
let sessionDone = session.getSettings().done === true;

/** Render the mini window state while one is open, except that an ended or done session always shows. */
function showStatus() {
    renderStatus(miniKind && wakeState !== 'ended' && wakeState !== 'done' ? miniKind : wakeState);
}

/**
 * Apply timer settings. This is a manual start, so it also clears a done signal, and jobs that
 * finished before now no longer count.
 * @param {number|null} deadline Epoch milliseconds or no limit.
 * @param {object|null} duration Editor duration.
 */
function applyTimer(deadline, duration) {
    session.apply({ deadline, duration, done: false, resumedAt: Date.now() });
}

/** Controller for this document's actual lock. */
const controller = createWakeController(state => {
    wakeState = state;
    record('state ' + state);
    showStatus();
}, () => {
    updateScheduleSummary();
    updateDraft();
}, { visible: t('title.visible'), hidden: t('title.hidden') });

/**
 * @returns {boolean} Whether the deadline has passed.
 */
function isScheduleExpired() {
    return scheduledEndTime !== null && Date.now() >= scheduledEndTime;
}

/**
 * Format the deadline in local time.
 * @param {number} timestamp Epoch milliseconds.
 * @returns {string} Local date and time.
 */
function formatLocalTime(timestamp) {
    return new Date(timestamp).toLocaleString(document.documentElement.lang, {
        dateStyle: 'medium',
        timeStyle: 'short'
    });
}

/**
 * Validate the timer draft.
 * @returns {{hours?: number, minutes?: number, error?: string}} Duration or error.
 */
function readDuration() {
    /** Parsed draft hours. */
    const hours = Number(hoursInput.value);
    /** Parsed draft minutes. */
    const minutes = Number(minutesInput.value);
    if (!hoursInput.validity.valid || !minutesInput.validity.valid ||
            !Number.isInteger(hours) || !Number.isInteger(minutes)) {
        return { error: t('error.range') };
    }
    if (hours * 60 + minutes < 1) {
        return { error: t('error.min') };
    }
    return { hours, minutes };
}

/** Refresh validation and unapplied draft notices. */
function updateDraft() {
    /** Validated editor draft. */
    const draft = readDuration();
    /** Whether application changes the active setting. */
    const changed = !appliedDuration ||
        draft.hours !== appliedDuration.hours ||
        draft.minutes !== appliedDuration.minutes ||
        isScheduleExpired();
    /** Whether a valid draft needs application. */
    const pending = draftTouched && !draft.error && changed;

    applyButton.disabled = Boolean(draft.error) || !changed;
    applyButton.dataset.pending = String(pending);
    pendingText.textContent = pending
        ? (scheduledEndTime === null || isScheduleExpired()
            ? t('pending.noLimit')
            : t('pending.changes'))
        : '';
    pendingNotice.hidden = !pending;
    errorText.textContent = draftTouched ? draft.error || '' : '';
    errorNotice.hidden = !errorText.textContent;

    /** Whether valid fields specify no duration. */
    const zeroDuration = !draft.error ? false :
        hoursInput.validity.valid && minutesInput.validity.valid &&
        Number(hoursInput.value) + Number(minutesInput.value) === 0;
    hoursInput.setAttribute('aria-invalid',
        String(draftTouched && (!hoursInput.validity.valid || zeroDuration)));
    minutesInput.setAttribute('aria-invalid',
        String(draftTouched && (!minutesInput.validity.valid || zeroDuration)));
}

/** Display the applied deadline. */
function updateScheduleSummary() {
    cancelControl.hidden = scheduledEndTime === null;
    // "No time limit" next to a stopped status reads as a contradiction, so name the reason instead.
    scheduleInfo.textContent = sessionDone
        ? t('timer.done')
        : scheduledEndTime === null
        ? t('timer.noLimit')
        : isScheduleExpired()
            ? t('timer.ended')
            : t('timer.endsAt', { time: formatLocalTime(scheduledEndTime) });
}

timerSettings.addEventListener('toggle', () => {
    if (timerSettings.open) {
        draftTouched = true;
        updateDraft();
    }
});

for (const input of [hoursInput, minutesInput]) {
    input.addEventListener('input', () => {
        draftTouched = true;
        updateDraft();
    });
}

scheduleForm.addEventListener('submit', event => {
    event.preventDefault();
    draftTouched = true;
    /** Validated editor draft. */
    const draft = readDuration();
    updateDraft();
    if (draft.error || applyButton.disabled) {
        return;
    }

    appliedDuration = { hours: draft.hours, minutes: draft.minutes };
    scheduledEndTime = Date.now() + (draft.hours * 60 + draft.minutes) * 60 * 1000;
    // The draft is applied; only a later visit to the editor may raise the unapplied notice again,
    // so expiry alone never shows it.
    draftTouched = false;
    updateScheduleSummary();
    updateDraft();
    // The summary line confirms the timer, so close the editor and keep focus on its toggle.
    timerSettings.open = false;
    timerSettings.querySelector('summary').focus();
    applyTimer(scheduledEndTime, appliedDuration);
});

/** Remove the timer, which also resumes the wake lock after it ended or a done signal. */
function cancelTimer() {
    scheduledEndTime = null;
    appliedDuration = null;
    // Reset the editor so cancelling does not immediately create a new reminder.
    hoursInput.value = '1';
    minutesInput.value = '0';
    draftTouched = false;
    timerSettings.open = false;
    updateScheduleSummary();
    updateDraft();
    timerSettings.querySelector('summary').focus();
    applyTimer(null, null);
}

cancelButton.addEventListener('click', cancelTimer);
document.getElementById('resume-awake').addEventListener('click', cancelTimer);

session.subscribe(settings => {
    sessionDone = settings.done === true;
    scheduledEndTime = settings.deadline;
    appliedDuration = settings.duration;
    if (!draftTouched) {
        hoursInput.value = String(appliedDuration?.hours ?? 1);
        minutesInput.value = String(appliedDuration?.minutes ?? 0);
    }
    updateScheduleSummary();
    updateDraft();
    controller.setDone(settings.done === true);
    controller.setDeadline(scheduledEndTime);
});
setupMiniButtons(session, kind => {
    miniKind = kind;
    record('mini window ' + (kind ?? 'none'));
    showStatus();
});
setupLanguageSwitch();
/** Quiet done-signal line in the footer: connection and unreturned tickets; empty without EventSource. */
const signalStatus = document.getElementById('signal-status');
setupDoneSignal(session, (state, waiting) => {
    signalStatus.textContent = state === 'idle' ? ''
        : waiting > 0 ? t('signal.waiting', { n: waiting }) : t('signal.' + state);
});
controller.start();
