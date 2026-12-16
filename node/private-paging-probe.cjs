/* Synthetic rapid-paging probe; loaded only by the workspace benchmark. */
'use strict';
const assert = require('node:assert/strict');

// Injected before a copy of gallery.js. It observes real controls and DOM updates;
// it never replaces a bridge method, enables a control, or changes privacy policy.
// Captured data is bounded numeric/boolean timing and correctness information.
const rendererProbe = `(() => {
  const grid = document.getElementById('gallery-grid');
  const content = document.getElementById('gallery-content');
  let active;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const now = () => performance.now();
  const cards = () => [...grid.querySelectorAll('.video-card')];
  const validPage = (page, items = cards()) => items.length === 48
    && document.getElementById('page-label').textContent.startsWith('Page ' + page + ' of ')
    && grid.getAttribute('aria-busy') === 'false'
    && items.every((card, index) => card.querySelector('.video-title')?.textContent
      === 'Synthetic archive ' + String((page - 1) * 48 + index).padStart(6, '0'));
  const visibleImages = () => {
    const viewport = content.getBoundingClientRect();
    return cards().filter(card => {
      const box = card.getBoundingClientRect();
      return box.bottom > viewport.top && box.top < viewport.bottom;
    }).map(card => card.querySelector('img'));
  };
  const summary = values => {
    const sorted = values.slice().sort((a, b) => a - b);
    return { count: values.length, p95Ms: sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0,
      maxMs: sorted.at(-1) ?? 0, over50Ms: values.filter(value => value > 50).length };
  };
  // Failure codes: 1 overlapping probe, 2 initial page, 3 burst timeout,
  // 4 admission before publication, 5 final images, 6 image decode,
  // 7 final stability, 8 visibility interrupted, 99 unexpected exception. Checkpoints: 0 initial,
  // 1 setup, 2 burst, 3 cards complete, 4 images, 5 decode, 6 frames, 7 quiet.
  function failure(code) { const error = new Error('Synthetic paging probe unavailable.'); error.probeCode = code; return error; }
  function diagnostic(code, state, checkpoint) {
    const value = { code, checkpoint, page: state?.page ?? 2, attempts: state?.attempts ?? 0,
      accepted: state?.accepted ?? 0, completed: state?.completed ?? 0, disabledAttempts: state?.disabledAttempts ?? 0,
      pending: Boolean(state?.pending), pendingPage: state?.pending?.page ?? 0,
      maxDomCards: state?.maxDomCards ?? 0, invalidCardCounts: state?.invalidCardCounts ?? 0,
      wrongPublications: state?.wrongPublications ?? 0, retainedOldSources: state?.retainedOldSources ?? 0,
      imageLoads: state?.imageLoads ?? 0, imageErrors: state?.imageErrors ?? 0,
      hiddenEvents: state?.visibility?.hiddenEvents ?? 0, documentHidden: document.hidden === true };
    try {
      const items = cards(); const images = items.map(card => card.querySelector('img')).filter(Boolean);
      const visible = visibleImages().filter(Boolean);
      Object.assign(value, { cards: items.length, images: images.length, sources: images.filter(image => image.hasAttribute('src')).length,
        pageLabelMatches: Boolean(document.getElementById('page-label')?.textContent.startsWith('Page ' + value.page + ' of ')),
        pageValid: validPage(value.page, items), busy: grid.getAttribute('aria-busy') === 'true',
        visibleImages: visible.length, visibleSources: visible.filter(image => image.hasAttribute('src')).length, completeVisible: visible.filter(image => image.complete).length,
        hiddenVisible: visible.filter(image => image.hidden).length,
        validVisible: visible.filter(image => !image.hidden && image.complete && image.naturalWidth === 256).length,
        nextDisabled: Boolean(document.getElementById('next-page')?.disabled),
        previousDisabled: Boolean(document.getElementById('previous-page')?.disabled) });
    } catch { value.inspectionFailed = true; }
    return value;
  }
  function observe() {
    const state = active;
    if (!state) { return; }
    const items = cards();
    state.maxDomCards = Math.max(state.maxDomCards, items.length);
    if (items.length > 48) { state.invalidCardCounts++; }
    if (!state.pending || items.length === 0 || grid.getAttribute('aria-busy') === 'true') { return; }
    if (!validPage(state.pending.page, items)) { state.wrongPublications++; return; }
    const round = state.rounds[state.pending.round];
    round.cardReadyMs.push(now() - state.pending.started);
    state.completed++;
    state.pending = undefined;
  }
  new MutationObserver(observe).observe(grid, { childList: true, attributes: true, attributeFilter: ['aria-busy'] });
  document.addEventListener('load', event => {
    if (active && event.target instanceof HTMLImageElement && event.target.closest('#gallery-grid')) { active.imageLoads++; }
  }, true);
  document.addEventListener('error', event => {
    if (active && event.target instanceof HTMLImageElement && event.target.closest('#gallery-grid')) { active.imageErrors++; }
  }, true);
  globalThis.__privatePagingProbe = { run: async () => {
    if (active) { return { failed: true, diagnostic: diagnostic(1, active, 0) }; }
    try {
      if (!validPage(2)) { return { failed: true, diagnostic: diagnostic(2, undefined, 0) }; }
    } catch { return { failed: true, diagnostic: diagnostic(2, undefined, 0) }; }
    let checkpoint = 1;
    const state = active = { page: 2, direction: 1, accepted: 0, completed: 0, attempts: 0, disabledAttempts: 0,
      pending: undefined, maxDomCards: 48, invalidCardCounts: 0, wrongPublications: 0, retainedOldSources: 0,
      visibility: { initiallyHidden: document.hidden, hiddenEvents: 0, finallyHidden: false },
      imageLoads: 0, imageErrors: 0, frames: [], timers: [], samplesTruncated: false,
      rounds: Array.from({ length: 3 }, () => ({ attempts: 0, disabledAttempts: 0, accepted: 0, cardReadyMs: [] })) };
    const visibilityChanged = () => { if (document.hidden) { state.visibility.hiddenEvents++; } };
    document.addEventListener('visibilitychange', visibilityChanged);
    let sampling = true;
    let frameHandle;
    let timerHandle;
    let previousFrame = now();
    let previousTimer = previousFrame;
    const append = (values, value) => {
      if (values.length < 4096) { values.push(value); } else { state.samplesTruncated = true; }
    };
    const frame = timestamp => {
      if (!sampling) { return; }
      append(state.frames, Math.max(0, timestamp - previousFrame)); previousFrame = timestamp;
      frameHandle = requestAnimationFrame(frame);
    };
    const timer = () => {
      if (!sampling) { return; }
      const timestamp = now(); append(state.timers, timestamp - previousTimer); previousTimer = timestamp;
      timerHandle = setTimeout(timer, 20);
    };
    frameHandle = requestAnimationFrame(frame); timerHandle = setTimeout(timer, 20);
    const start = now();
    try {
      checkpoint = 2;
      if (state.visibility.initiallyHidden) { throw failure(8); }
      while (state.completed < 60) {
        if (now() - start > 30000) { throw failure(3); }
        if (state.accepted < 60) {
          if (state.page === 20) { state.direction = -1; }
          if (state.page === 1) { state.direction = 1; }
          const button = document.getElementById(state.direction > 0 ? 'next-page' : 'previous-page');
          const roundIndex = Math.floor(state.accepted / 20);
          const round = state.rounds[roundIndex];
          state.attempts++; round.attempts++;
          if (button.disabled) {
            state.disabledAttempts++; round.disabledAttempts++;
            button.click(); // A disabled native button ignores this attempt.
          } else {
            if (state.pending) { throw failure(4); }
            const oldImages = cards().map(card => card.querySelector('img'));
            const page = state.page + state.direction;
            state.pending = { page, round: roundIndex, started: now() };
            state.page = page; state.accepted++; round.accepted++;
            button.click();
            state.retainedOldSources += oldImages.filter(image => image?.hasAttribute('src')).length;
          }
        }
        await wait(20);
      }
      const burstMs = now() - start;
      checkpoint = 3;
      sampling = false; cancelAnimationFrame(frameHandle); clearTimeout(timerHandle);
      observe();
      const finalStarted = now();
      checkpoint = 4;
      let images;
      while (now() - finalStarted < 15000) {
        images = visibleImages();
        if (validPage(state.page) && images.length > 0 && images.every(image => image && !image.hidden
          && image.complete && image.naturalWidth === 256)) { break; }
        await wait(10);
      }
      if (!validPage(state.page) || !images?.length || images.some(image => !image || image.hidden
        || !image.complete || image.naturalWidth !== 256)) { throw failure(5); }
      checkpoint = 5;
      try { await Promise.all(images.map(image => image.decode())); } catch { throw failure(6); }
      const finalDecodedMs = now() - finalStarted;
      checkpoint = 6;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const finalPaintOpportunityMs = now() - finalStarted;
      checkpoint = 7;
      await wait(200);
      const quietImages = visibleImages();
      const stableFinalPage = validPage(state.page) && quietImages.length === images.length
        && quietImages.every(image => !image.hidden && image.complete && image.naturalWidth === 256);
      if (!stableFinalPage) { throw failure(7); }
      state.visibility.finallyHidden = document.hidden;
      if (state.visibility.hiddenEvents || state.visibility.finallyHidden) { throw failure(8); }
      return { visibility: state.visibility, attempts: state.attempts, disabledAttempts: state.disabledAttempts, accepted: state.accepted,
        completed: state.completed, firstPage: 2, finalPage: state.page, burstMs,
        maxDomCards: state.maxDomCards, invalidCardCounts: state.invalidCardCounts,
        wrongPublications: state.wrongPublications, retainedOldSources: state.retainedOldSources,
        imageLoads: state.imageLoads, imageErrors: state.imageErrors, visibleImages: images.length,
        finalDecodedMs, finalPaintOpportunityMs, quietMs: 200, stableFinalPage,
        frameGaps: summary(state.frames), timerGaps: summary(state.timers),
        samplesTruncated: state.samplesTruncated, rounds: state.rounds };
    } catch (error) {
      return { failed: true, diagnostic: diagnostic(Number.isInteger(error?.probeCode) ? error.probeCode : 99, state, checkpoint) };
    } finally {
      sampling = false; cancelAnimationFrame(frameHandle); clearTimeout(timerHandle); active = undefined;
      document.removeEventListener('visibilitychange', visibilityChanged);
    }
  } };
})();\n`;

async function measureRapidPaging({ window, evaluate }) {
  let result;
  try { result = await evaluate(window, 'globalThis.__privatePagingProbe.run()'); }
  catch {
    const error = new Error('Synthetic paging evaluation unavailable.');
    error.diagnostic = { code: 90 }; throw error;
  }
  if (result?.failed === true) {
    const error = new Error('Synthetic paging observation failed.');
    const diagnostic = result.diagnostic;
    error.diagnostic = diagnostic && Object.keys(diagnostic).length <= 40
      && Object.values(diagnostic).every(value => typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)))
      ? diagnostic : { code: 91 };
    throw error;
  }
  assert.equal(result.accepted, 60); assert.equal(result.completed, 60);
  assert.equal(result.maxDomCards, 48); assert.equal(result.invalidCardCounts, 0);
  assert.equal(result.wrongPublications, 0); assert.equal(result.retainedOldSources, 0);
  assert.equal(result.stableFinalPage, true); assert.equal(result.samplesTruncated, false);
  assert.equal(result.attempts, result.accepted + result.disabledAttempts);
  assert.equal(result.rounds.length, 3);
  for (const round of result.rounds) {
    assert.equal(round.accepted, 20); assert.equal(round.cardReadyMs.length, 20);
    assert.equal(round.attempts, round.accepted + round.disabledAttempts);
  }
  return result;
}

module.exports = { rendererProbe, measureRapidPaging };
