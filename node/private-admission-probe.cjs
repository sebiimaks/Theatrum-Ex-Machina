/* Deterministic admission/retry diagnostic for the synthetic workspace benchmark. */
'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

// Use the real reservation path and unchanged limits. This helper is never
// installed in the application, and never reads image bodies or resource URLs.
async function measureAdmissionRetry({ window, evaluate, delay, pageReady, hub, imageDiagnostic }) {
  const IMAGE_BYTES = 32 * 1024 * 1024;
  const BUDGET_BYTES = 4 * IMAGE_BYTES;
  assert.equal(typeof hub.reserveResponse, 'function');
  assert.equal(typeof imageDiagnostic?.snapshot, 'function');
  const renderer = () => evaluate(window, `(() => {
    const grid = document.getElementById('gallery-grid');
    const cards = [...grid.querySelectorAll('.video-card')];
    return { hidden: document.hidden, cards: cards.length,
      pageTwo: document.getElementById('page-label').textContent.startsWith('Page 2 of '),
      pageThree: document.getElementById('page-label').textContent.startsWith('Page 3 of '),
      busy: grid.getAttribute('aria-busy') === 'true',
      diagnostic: globalThis.__privateImageDiagnostic.snapshot() };
  })()`);

  // The caller has decoded page 2. Let its prefetched images finish too, so
  // every forced failure below belongs to the next, continuously current page.
  const drainStarted = performance.now();
  let quietSince;
  let previousReads;
  while (true) {
    const main = imageDiagnostic.snapshot();
    const idle = main.reservations.observedActive === 0
      && main.reads.calls === main.reads.succeeded + main.reads.failed;
    if (idle && previousReads === main.reads.calls) { quietSince ??= performance.now(); }
    else { quietSince = undefined; }
    previousReads = main.reads.calls;
    if (quietSince !== undefined && performance.now() - quietSince >= 100) { break; }
    assert.ok(performance.now() - drainStarted < 3000, 'Existing synthetic previews did not settle.');
    await delay(10);
  }

  const baselineRenderer = await renderer();
  assert.equal(baselineRenderer.hidden, false);
  assert.equal(baselineRenderer.pageTwo, true);
  assert.equal(baselineRenderer.cards, 48);
  assert.equal(baselineRenderer.busy, false);
  assert.equal(baselineRenderer.diagnostic.unresolvedErrors, 0);
  assert.equal(baselineRenderer.diagnostic.truncated, false);
  const baseline = imageDiagnostic.snapshot();
  assert.equal(baseline.reservations.observedActive, 0);
  const releases = [];
  const releaseAll = () => {
    while (releases.length) { releases.pop()(); }
  };
  try {
    for (let index = 0; index < 4; index++) { releases.push(hub.reserveResponse(IMAGE_BYTES)); }
    const reserved = imageDiagnostic.snapshot();
    assert.equal(reserved.reservations.observedActive, 4);
    assert.equal(reserved.reservations.observedBytes, BUDGET_BYTES);
    await evaluate(window, "document.getElementById('next-page').click()");

    const heldStarted = performance.now();
    let held;
    let failed;
    while (true) {
      failed = await renderer();
      held = imageDiagnostic.snapshot();
      assert.equal(failed.hidden, false);
      assert.equal(held.reads.calls, baseline.reads.calls, 'Saturated admission must reject before a preview read.');
      if (held.previews.rejectedDueToReservation > baseline.previews.rejectedDueToReservation
        && failed.diagnostic.errors > baselineRenderer.diagnostic.errors) { break; }
      assert.ok(performance.now() - heldStarted < 3000, 'Saturated admission did not produce a synthetic image error.');
      await delay(5);
    }
    assert.equal(failed.pageThree, true);
    assert.equal(failed.cards, 48);
    assert.equal(failed.diagnostic.truncated, false);
    const releasedAt = performance.now();
    releaseAll();

    // Only gallery.js's existing retry timers may restart failed images. Keep
    // this page in place; no reload, source assignment or manual retry occurs.
    await pageReady(window, 3);
    const releaseToReadyMs = performance.now() - releasedAt;
    let recovered;
    let final;
    const recoveryStarted = performance.now();
    while (true) {
      recovered = await renderer();
      final = imageDiagnostic.snapshot();
      assert.equal(recovered.hidden, false);
      assert.equal(recovered.pageThree, true);
      assert.equal(recovered.cards, 48);
      assert.equal(recovered.diagnostic.truncated, false);
      assert.equal(recovered.diagnostic.retiredErrors, baselineRenderer.diagnostic.retiredErrors,
        'The forced failures must recover on the same image elements.');
      if (recovered.diagnostic.unresolvedErrors === 0 && final.reservations.observedActive === 0) { break; }
      assert.ok(performance.now() - recoveryStarted < 5000, 'Synthetic prefetched image retries did not recover.');
      await delay(10);
    }
    const errors = recovered.diagnostic.errors - baselineRenderer.diagnostic.errors;
    const recoveredErrors = recovered.diagnostic.recoveredErrors - baselineRenderer.diagnostic.recoveredErrors;
    const failedImages = recovered.diagnostic.failedImages - baselineRenderer.diagnostic.failedImages;
    const recoveredImages = recovered.diagnostic.recoveredImages - baselineRenderer.diagnostic.recoveredImages;
    assert.ok(errors > 0);
    assert.equal(recoveredErrors, errors);
    assert.equal(recoveredImages, failedImages);
    const records = recovered.diagnostic.records.slice(baselineRenderer.diagnostic.records.length);
    assert.equal(records.length, errors);
    assert.ok(records.every(record => record.recovered && !record.retired));
    assert.ok(final.reservations.maxObservedActive <= 4);
    assert.ok(final.reservations.maxObservedBytes <= BUDGET_BYTES);
    assert.equal(final.reservations.observedBytes, 0);
    assert.equal(final.reads.failed, baseline.reads.failed);
    assert.equal(final.decryptions.failed, baseline.decryptions.failed);
    const result = {
      heldReservations: 4, heldBytes: BUDGET_BYTES,
      rejectionsWhileHeld: held.previews.rejectedDueToReservation - baseline.previews.rejectedDueToReservation,
      totalReservationRejections: final.previews.rejectedDueToReservation - baseline.previews.rejectedDueToReservation,
      previewReadsWhileHeld: held.reads.calls - baseline.reads.calls,
      previewReadsAfterRelease: final.reads.calls - held.reads.calls,
      errors, failedImages, recoveredErrors, recoveredImages,
      retiredErrors: recovered.diagnostic.retiredErrors - baselineRenderer.diagnostic.retiredErrors,
      unresolvedErrors: recovered.diagnostic.unresolvedErrors,
      maxObservedReservations: final.reservations.maxObservedActive,
      maxObservedBytes: final.reservations.maxObservedBytes,
      releaseToReadyMs, releaseToAllRecoveredMs: performance.now() - releasedAt,
      samePageRecovered: true, noReloadOrManualRetry: true,
    };
    await evaluate(window, "document.getElementById('previous-page').click()");
    await pageReady(window, 2);
    return result;
  } finally { releaseAll(); }
}

module.exports = { measureAdmissionRetry };
