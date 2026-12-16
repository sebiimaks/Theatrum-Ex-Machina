/* Numeric-only observations for the synthetic workspace benchmark. */
'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const MAX_COUNT = Number.MAX_SAFE_INTEGER;
const increment = (target, key, amount = 1) => { target[key] = Math.min(MAX_COUNT, target[key] + amount); };
const elapsed = started => Math.max(0, Math.min(86400000, performance.now() - started));
const fresh = () => ({
  reservations: { attempts: 0, successes: 0, rejections: 0, releases: 0,
    observedActive: 0, observedBytes: 0, maxObservedActive: 0, maxObservedBytes: 0,
    totalReleaseMs: 0, maxReleaseMs: 0, lockReleaseBypass: true },
  previews: { calls: 0, resolved: 0, status2xx: 0, status404: 0, status503: 0,
    statusOther: 0, rejected: 0, rejectedWithAbort: 0, rejectedWithoutAbort: 0,
    rejectedDueToReservation: 0, unclassifiedRejection: 0 },
  reads: { calls: 0, succeeded: 0, failed: 0 },
  decryptions: { calls: 0, succeeded: 0, failed: 0 },
});

/**
 * Install before measuring. Observations retain neither arguments nor results.
 * Promise-returning wrappers return the original promise, and never touch bodies.
 * Take snapshots before lock: lock directly invokes stored original release
 * callbacks, bypassing the release wrapper returned to createPreviewResponse.
 */
function installImageDiagnostic({ Session, catalogue, crypto }) {
  const owner = Session.prototype;
  const reserve = owner.reserveResponse;
  const preview = owner.createPreviewResponse;
  const read = catalogue.readPrivateHubPreview;
  const decrypt = crypto.decryptPrivateHubRecord;
  for (const fn of [reserve, preview, read, decrypt]) { assert.equal(typeof fn, 'function'); }
  let cycle = fresh();
  let constructing;

  owner.reserveResponse = function (...args) {
    const target = cycle.reservations;
    const context = constructing;
    increment(target, 'attempts');
    let release;
    try { release = reserve.apply(this, args); }
    catch (error) {
      increment(target, 'rejections');
      if (context) { context.reservationRejected = true; }
      throw error;
    }
    const bytes = Number.isFinite(args[0]) && args[0] >= 0 ? args[0] : 0;
    const started = performance.now();
    increment(target, 'successes');
    increment(target, 'observedActive');
    increment(target, 'observedBytes', bytes);
    target.maxObservedActive = Math.max(target.maxObservedActive, target.observedActive);
    target.maxObservedBytes = Math.max(target.maxObservedBytes, target.observedBytes);
    let finished = false;
    return function (...releaseArgs) {
      try { return release.apply(this, releaseArgs); }
      finally {
        if (!finished) {
          finished = true;
          increment(target, 'releases');
          target.observedActive = Math.max(0, target.observedActive - 1);
          target.observedBytes = Math.max(0, target.observedBytes - bytes);
          const duration = elapsed(started);
          increment(target, 'totalReleaseMs', duration);
          target.maxReleaseMs = Math.max(target.maxReleaseMs, duration);
        }
      }
    };
  };

  owner.createPreviewResponse = function (...args) {
    const target = cycle.previews;
    const signal = args[3]?.signal;
    const context = { reservationRejected: false };
    increment(target, 'calls');
    const previous = constructing;
    constructing = context;
    const rejected = () => {
      increment(target, 'rejected');
      const aborted = signal?.aborted === true;
      increment(target, aborted ? 'rejectedWithAbort' : 'rejectedWithoutAbort');
      if (context.reservationRejected) { increment(target, 'rejectedDueToReservation'); }
      else if (!aborted) { increment(target, 'unclassifiedRejection'); }
    };
    let result;
    try { result = preview.apply(this, args); }
    catch (error) { rejected(); throw error; }
    finally { constructing = previous; }
    // Observe on a handled branch; preserve the original promise and Response.
    void result.then(response => {
      increment(target, 'resolved');
      const status = response.status;
      increment(target, status >= 200 && status < 300 ? 'status2xx'
        : status === 404 ? 'status404' : status === 503 ? 'status503' : 'statusOther');
    }, rejected);
    return result;
  };

  catalogue.readPrivateHubPreview = function (...args) {
    const target = cycle.reads;
    increment(target, 'calls');
    let result;
    try { result = read.apply(this, args); }
    catch (error) { increment(target, 'failed'); throw error; }
    void result.then(() => increment(target, 'succeeded'), () => increment(target, 'failed'));
    return result;
  };
  crypto.decryptPrivateHubRecord = function (...args) {
    const target = cycle.decryptions;
    increment(target, 'calls');
    try {
      const result = decrypt.apply(this, args);
      increment(target, 'succeeded');
      return result;
    } catch (error) { increment(target, 'failed'); throw error; }
  };

  return {
    startCycle() { cycle = fresh(); },
    snapshot() { return Object.fromEntries(Object.entries(cycle).map(([name, value]) => [name, { ...value }])); },
  };
}

// Injected before the copied gallery script. Only numeric/boolean observations
// leave the renderer; WeakMap keys never keep removed image elements alive.
const rendererProbe = `(() => {
  const grid = document.getElementById('gallery-grid');
  const started = performance.now();
  const MAX_COUNT = Number.MAX_SAFE_INTEGER;
  const failures = new WeakMap();
  const records = [];
  const totals = { errors: 0, failedImages: 0, repeatedErrors: 0, recoveredImages: 0,
    recoveredErrors: 0, retiredImages: 0, retiredErrors: 0, truncated: false };
  const add = (key, amount = 1) => { totals[key] = Math.min(MAX_COUNT, totals[key] + amount); };
  function settle(image, recovered) {
    const state = failures.get(image);
    if (!state?.pending) { return; }
    state.pending = false;
    add(recovered ? 'recoveredImages' : 'retiredImages');
    add(recovered ? 'recoveredErrors' : 'retiredErrors', state.count);
    for (const record of state.records) { record[recovered ? 'recovered' : 'retired'] = true; }
    state.records.length = 0;
  }
  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.closest('#gallery-grid')) { return; }
    add('errors');
    let state = failures.get(image);
    if (!state?.pending) {
      state = { pending: true, count: 0, records: [] };
      failures.set(image, state);
      add('failedImages');
    } else { add('repeatedErrors'); }
    state.count = Math.min(MAX_COUNT, state.count + 1);
    if (records.length < 100) {
      const record = { elapsedMs: Math.max(0, Math.min(86400000, performance.now() - started)),
        connected: image.isConnected, inGrid: grid.contains(image), sourcePresent: image.hasAttribute('src'),
        handlerPresent: typeof image.onerror === 'function', busy: grid.getAttribute('aria-busy') === 'true',
        complete: image.complete, naturalWidth: image.naturalWidth, recovered: false, retired: false };
      records.push(record); state.records.push(record);
    } else { totals.truncated = true; }
  }, true);
  document.addEventListener('load', event => {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.closest('#gallery-grid')) { settle(image, true); }
  }, true);
  const retire = image => {
    if (image instanceof HTMLImageElement && (!image.isConnected || !grid.contains(image))) { settle(image, false); }
  };
  new MutationObserver(changes => {
    for (const change of changes) {
      for (const node of change.removedNodes) {
        retire(node);
        if (node instanceof Element) { for (const image of node.querySelectorAll('img')) { retire(image); } }
      }
    }
  }).observe(grid, { childList: true, subtree: true });
  globalThis.__privateImageDiagnostic = { snapshot: () => ({ ...totals,
    unresolvedErrors: Math.max(0, totals.errors - totals.recoveredErrors - totals.retiredErrors),
    records: records.map(record => ({ ...record })) }) };
})();\n`;

module.exports = { installImageDiagnostic, rendererProbe };
