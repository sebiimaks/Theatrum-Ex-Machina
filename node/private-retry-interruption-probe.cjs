/* Native retry interruption checks for synthetic workspace fixtures only. */
'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const IMAGE_BYTES = 32 * 1024 * 1024;
const OBSERVE_MS = 1200; // Beyond the unchanged 300 + 600 ms automatic retry delays.
const MARKER = 'PRIVATE_RETRY_INTERRUPT:';
const snapshotCode = 'globalThis.__privateRetryTimerProbe.snapshot()';

async function measureRetryInterruption({ mode, retryDelay, sourcePage, window, evaluate, delay, pageReady,
  hub, generation, imageDiagnostic, capsule, ipcMain, metrics }) {
  assert.ok(['navigation', 'lock'].includes(mode));
  assert.ok([300, 600].includes(retryDelay));
  assert.ok(Number.isInteger(sourcePage) && sourcePage >= 3 && sourcePage <= 19);
  const contents = window.webContents;
  const originalPreview = hub.createPreviewResponse;
  const targeted = new Set(Array.from({ length: 48 }, (_, index) => 'startup-video-' + ((sourcePage - 1) * 48 + index)));
  let targetCalls = 0;
  let action;
  let actionCalls = 0;
  let malformedMessage = false;
  let lockCalls = 0;
  const revokeSignal = hub.revocationSignal(generation);
  const revokedDrain = hub.revocationDrained(generation);
  hub.createPreviewResponse = function (...args) {
    if (targeted.has(args[2])) { targetCalls++; }
    return originalPreview.apply(this, args);
  };
  const onConsole = (details, legacyLevel, legacyMessage) => {
    const message = details.message ?? legacyMessage;
    if (typeof message !== 'string' || !message.startsWith(MARKER)) { return; }
    try {
      assert.ok(message.length < 4096 && action === undefined);
      const value = JSON.parse(message.slice(MARKER.length));
      assert.ok(value && !Array.isArray(value) && Object.keys(value).length <= 40);
      assert.ok(Object.values(value).every(item => typeof item === 'boolean'
        || typeof item === 'number' && Number.isFinite(item) && item >= 0));
      action = value; actionCalls = targetCalls;
    } catch { malformedMessage = true; }
  };
  const onLock = event => { if (event.sender === contents) { lockCalls++; } };
  contents.on('console-message', onConsole);
  ipcMain.prependListener('private-gallery-lock', onLock);
  const releases = [];
  const releaseAll = () => { while (releases.length) { releases.pop()(); } };
  async function until(test, milliseconds, message) {
    const started = performance.now();
    while (!test()) {
      assert.ok(!malformedMessage && performance.now() - started < milliseconds, message);
      await delay(5);
    }
  }
  async function settle() {
    let quietSince;
    let previous;
    const started = performance.now();
    while (true) {
      const data = imageDiagnostic.snapshot();
      if (data.reservations.observedActive === 0 && data.reads.calls === data.reads.succeeded + data.reads.failed
        && data.previews.calls === previous) { quietSince ??= performance.now(); }
      else { quietSince = undefined; }
      if (quietSince !== undefined && performance.now() - quietSince >= 100) { return; }
      previous = data.previews.calls;
      assert.ok(performance.now() - started < 5000, 'Synthetic preview work did not settle.');
      await delay(10);
    }
  }
  try {
    await settle();
    const baseline = imageDiagnostic.snapshot();
    for (let i = 0; i < 4; i++) { releases.push(hub.reserveResponse(IMAGE_BYTES)); }
    await evaluate(window, `(() => {
      globalThis.__privateRetryTimerProbe.arm({ mode: '${mode}', retryDelay: ${retryDelay}, sourcePage: ${sourcePage} });
      document.getElementById('next-page').click();
    })()`);
    // The renderer reports numeric evidence before the genuine action. This
    // observer never delays or replaces the real Lock IPC/destruction path.
    await until(() => action !== undefined, 5000, 'Pending retry action was not observed.');
    assert.equal(malformedMessage, false);
    assert.equal(action.observedDelay, retryDelay);
    assert.ok(action.cohortCount > 0 && action.minRemainingMs >= 0);
    assert.ok(action[retryDelay === 300 ? 'pending300' : 'pending600'] > 0);
    assert.equal(action.hidden, false); assert.equal(action.hiddenAtAction, false); assert.equal(action.truncated, false);
    assert.equal(action.pageMatchesSource, true);
    assert.equal(action.cardsAtAction, 48);
    assert.ok(action.errorsBeforeAction > action.errorsAtArm);
    const afterAction = imageDiagnostic.snapshot();
    assert.equal(afterAction.reads.calls, baseline.reads.calls, 'Saturation must reject before reading previews.');
    assert.ok(afterAction.previews.rejectedDueToReservation > baseline.previews.rejectedDueToReservation);
    const common = { retryDelay, sourcePage, pendingAtAction: action,
      previewReadsWhileHeld: afterAction.reads.calls - baseline.reads.calls,
      admissionRejections: afterAction.previews.rejectedDueToReservation - baseline.previews.rejectedDueToReservation };
    if (mode === 'navigation') {
      releaseAll();
      await pageReady(window, sourcePage + 1);
      await settle();
      const atQuiet = targetCalls;
      const started = performance.now();
      await delay(OBSERVE_MS);
      const final = await evaluate(window, snapshotCode);
      assert.equal(final.actionTriggered, true); assert.equal(final.actionCompleted, true);
      assert.equal(final.cohortCleared, action.cohortCount); assert.equal(final.cohortFired, 0);
      assert.equal(final.active, 0); assert.equal(final.truncated, false);
      assert.equal(final.oldSources, 0); assert.equal(final.oldVisible, 0); assert.equal(final.oldConnected, 0);
      assert.equal(targetCalls, atQuiet, 'Retired page issued a preview request after settling.');
      assert.equal(lockCalls, 0); assert.equal(hub.isCurrent(generation), true);
      const checked = await evaluate(window, `(() => {
        const cards = [...document.querySelectorAll('#gallery-grid .video-card')];
        return document.getElementById('page-label').textContent.startsWith('Page ${sourcePage + 1} of ')
          && cards.length === 48 && cards.every((card,index) => card.querySelector('.video-title').textContent
            === 'Synthetic archive ' + String(${sourcePage * 48} + index).padStart(6,'0'));
      })()`);
      assert.equal(checked, true);
      const report = { ...common, final, observationMs: performance.now() - started,
        targetRequestsDuringRetirementDrain: atQuiet - actionCalls, targetRequestsAfterQuiet: targetCalls - atQuiet,
        correctReplacementPage: checked, windowRemainedOpen: !window.isDestroyed() };
      await evaluate(window, 'globalThis.__privateRetryTimerProbe.finish()');
      // Restore page 2 for the existing independent paging measurement.
      for (let page = sourcePage; page >= 2; page--) {
        await evaluate(window, "document.getElementById('previous-page').click()");
        await pageReady(window, page);
      }
      return report;
    }
    await until(() => lockCalls === 1 && window.isDestroyed(), 5000, 'The real Lock action did not destroy its window.');
    await capsule.closed;
    await revokedDrain;
    assert.equal(capsule.status.cleanupFailed, false);
    assert.equal(hub.isCurrent(generation), false); assert.equal(revokeSignal.aborted, true);
    assert.equal(hub.status.state, 'locked');
    assert.equal(metrics.activeLists, 0); assert.equal(metrics.activePreviews, 0);
    // Lock releases its original callbacks directly. Calling our held wrappers
    // now only balances the diagnostic; it does not substitute for real lock.
    releaseAll();
    const stopped = imageDiagnostic.snapshot();
    const started = performance.now();
    await delay(OBSERVE_MS);
    const final = imageDiagnostic.snapshot();
    assert.equal(final.previews.calls, stopped.previews.calls);
    assert.equal(final.reads.calls, stopped.reads.calls);
    assert.equal(final.decryptions.calls, stopped.decryptions.calls);
    assert.equal(lockCalls, 1); assert.equal(window.isDestroyed(), true);
    const readsBeforeDenied = final.reads.calls;
    const decryptionsBeforeDenied = final.decryptions.calls;
    await assert.rejects(hub.createPreviewResponse(generation, 'thumbnail', 'startup-video-' + ((sourcePage - 1) * 48),
      new Request('theatrum://app/media/thumbnail/synthetic')));
    const denied = imageDiagnostic.snapshot();
    assert.equal(denied.reads.calls, readsBeforeDenied); assert.equal(denied.decryptions.calls, decryptionsBeforeDenied);
    return { ...common, observationMs: performance.now() - started, lockCalls,
      generationRevoked: true, windowDestroyed: true, cleanupPassed: true,
      activeListHandlers: metrics.activeLists, activePreviewConstructions: metrics.activePreviews,
      previewCallsAfterClose: final.previews.calls - stopped.previews.calls,
      readsAfterClose: final.reads.calls - stopped.reads.calls, decryptionsAfterClose: final.decryptions.calls - stopped.decryptions.calls,
      staleGenerationDeniedBeforeRead: true, postDestructionCallbacksObservable: false };
  } finally {
    releaseAll();
    hub.createPreviewResponse = originalPreview;
    targeted.clear();
    ipcMain.removeListener('private-gallery-lock', onLock);
    if (!contents.isDestroyed()) { contents.removeListener('console-message', onConsole); }
  }
}
module.exports = { measureRetryInterruption };
