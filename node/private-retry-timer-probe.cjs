/* Native-timer observations for synthetic thumbnail retry interruption checks. */
'use strict';

const CONSOLE_MARKER = 'PRIVATE_RETRY_INTERRUPT:';

// Inject before the copied gallery script. The production source uses 300/600 ms
// only for image retries. No timer delay, callback argument or native handle is
// changed, and the diagnostic never reads preview URLs or image bodies.
const rendererProbe = `(() => {
  const nativeSetTimeout = window.setTimeout;
  const nativeClearTimeout = window.clearTimeout;
  const marker = ${JSON.stringify(CONSOLE_MARKER)};
  const MAX_RECORDS = 100;
  let current;
  let oldImages = [];
  const active = new Map();

  function unavailable() { throw new Error('Synthetic retry observation unavailable.'); }
  function imageErrors() {
    const value = globalThis.__privateImageDiagnostic?.snapshot().errors;
    if (!Number.isSafeInteger(value) || value < 0) { unavailable(); }
    return value;
  }
  function inspectOldImages(target) {
    if (!oldImages.length) { return; }
    target.oldSources = oldImages.filter(image => image.hasAttribute('src')).length;
    target.oldVisible = oldImages.filter(image => !image.hidden).length;
    target.oldConnected = oldImages.filter(image => image.isConnected).length;
  }
  function snapshot() {
    if (!current) { unavailable(); }
    inspectOldImages(current);
    return {
      navigation: current.navigation, armed: current.armed,
      actionTriggered: current.actionTriggered, actionCompleted: current.actionCompleted,
      observedDelay: current.retryDelay, sourcePage: current.sourcePage,
      scheduled: current.records.length,
      cleared: current.records.filter(record => record.cleared).length,
      fired: current.records.filter(record => record.fired).length,
      active: current.records.filter(record => record.active).length,
      cohortCount: current.records.filter(record => record.cohort).length,
      cohortCleared: current.records.filter(record => record.cohort && record.cleared).length,
      cohortFired: current.records.filter(record => record.cohort && record.fired).length,
      pending300: current.pending300, pending600: current.pending600,
      minRemainingMs: current.minRemainingMs,
      errorsAtArm: current.errorsAtArm, errorsBeforeAction: current.errorsBeforeAction,
      hidden: document.hidden, hiddenAtAction: current.hiddenAtAction,
      pageMatchesSource: current.pageMatchesSource, cardsAtAction: current.cardsAtAction,
      oldImages: current.oldImageCount, oldSources: current.oldSources,
      oldVisible: current.oldVisible, oldConnected: current.oldConnected,
      truncated: current.truncated,
    };
  }
  function interrupt(target) {
    if (current !== target || !target.armed || target.actionTriggered) { return; }
    const grid = document.getElementById('gallery-grid');
    const button = document.getElementById(target.navigation ? 'next-page' : 'lock-hub');
    const pending = target.records.filter(record => record.active);
    if (!pending.some(record => record.delay === target.retryDelay)) { unavailable(); }
    target.hiddenAtAction = document.hidden;
    target.pageMatchesSource = document.getElementById('page-label').textContent
      .startsWith('Page ' + target.sourcePage + ' of ');
    target.cardsAtAction = grid.querySelectorAll('.video-card').length;
    target.errorsBeforeAction = imageErrors();
    if (target.hiddenAtAction || !target.pageMatchesSource || target.cardsAtAction !== 48
      || grid.getAttribute('aria-busy') === 'true' || !button || button.disabled
      || target.errorsBeforeAction <= target.errorsAtArm) { unavailable(); }
    for (const record of pending) { record.cohort = true; }
    target.pending300 = pending.filter(record => record.delay === 300).length;
    target.pending600 = pending.filter(record => record.delay === 600).length;
    target.minRemainingMs = Math.max(0, Math.min(...pending.map(record => record.due - performance.now())));
    if (target.navigation) {
      oldImages = [...grid.querySelectorAll('img')];
      if (oldImages.length !== 48) { oldImages = []; unavailable(); }
      target.oldImageCount = oldImages.length;
    }
    target.actionTriggered = true;
    // The real Lock IPC may immediately destroy the renderer. Emit its bounded
    // pre-action observation first; the main harness fails if it is not received.
    console.info(marker + JSON.stringify(snapshot()));
    button.click();
    target.actionCompleted = true;
    inspectOldImages(target);
  }

  window.setTimeout = function (callback, milliseconds, ...args) {
    const target = current;
    if (!target?.armed || typeof callback !== 'function' || ![300, 600].includes(milliseconds)) {
      return Reflect.apply(nativeSetTimeout, this, [callback, milliseconds, ...args]);
    }
    if (target.records.length >= MAX_RECORDS) {
      target.truncated = true;
      return Reflect.apply(nativeSetTimeout, this, [callback, milliseconds, ...args]);
    }
    const record = { delay: milliseconds, due: performance.now() + milliseconds,
      active: true, cleared: false, fired: false, cohort: false };
    let handle;
    const observed = function (...callbackArgs) {
      record.active = false;
      record.fired = true;
      active.delete(handle);
      return Reflect.apply(callback, this, callbackArgs);
    };
    handle = Reflect.apply(nativeSetTimeout, this, [observed, milliseconds, ...args]);
    active.set(handle, record);
    target.records.push(record);
    if (milliseconds === target.retryDelay && !target.actionQueued) {
      target.actionQueued = true;
      // Wait for gallery.js to assign job.timer before the real control cancels
      // it. This neither delays the native retry nor invokes its callback.
      queueMicrotask(() => interrupt(target));
    }
    return handle;
  };
  window.clearTimeout = function (...args) {
    const result = Reflect.apply(nativeClearTimeout, this, args);
    const record = active.get(args[0]);
    if (record) {
      record.active = false;
      record.cleared = true;
      active.delete(args[0]);
    }
    return result;
  };

  globalThis.__privateRetryTimerProbe = {
    arm({ mode, retryDelay, sourcePage = 3 }) {
      if (active.size || current?.armed || oldImages.length || !['navigation', 'lock'].includes(mode)
        || ![300, 600].includes(retryDelay) || !Number.isSafeInteger(sourcePage) || sourcePage < 1) { unavailable(); }
      current = { navigation: mode === 'navigation', retryDelay, sourcePage, armed: true,
        actionQueued: false, actionTriggered: false, actionCompleted: false, records: [],
        pending300: 0, pending600: 0, minRemainingMs: 0, errorsAtArm: imageErrors(),
        errorsBeforeAction: 0, hiddenAtAction: false, pageMatchesSource: false, cardsAtAction: 0,
        oldImageCount: 0, oldSources: 0, oldVisible: 0, oldConnected: 0, truncated: false };
      return snapshot();
    },
    snapshot,
    finish() {
      if (!current) { unavailable(); }
      inspectOldImages(current);
      oldImages = [];
      current.armed = false;
      // Only observations are released. Native timers are never cancelled by
      // the probe; a subsequent arm requires every earlier timer to be settled.
      return snapshot();
    },
  };
})();\n`;

module.exports = { CONSOLE_MARKER, rendererProbe };
