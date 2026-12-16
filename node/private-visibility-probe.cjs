'use strict';
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
// Separate synthetic diagnostic: never installed in the application.
async function measureVisibility({ window, evaluate, delay, pageReady, previewCount }) {
  const snapshot = () => evaluate(window, `(() => {
    const cards = [...document.querySelectorAll('#gallery-grid .video-card')];
    const images = cards.map(card => card.querySelector('img'));
    return { documentHidden: document.hidden, cards: cards.length,
      pageThree: document.getElementById('page-label').textContent.startsWith('Page 3 of '),
      sources: images.filter(image => image.hasAttribute('src')).length,
      complete: images.filter(image => image.complete).length,
      valid: images.filter(image => !image.hidden && image.naturalWidth === 256).length,
      pendingObserverJobs: cards.filter(card => Boolean(card.querySelector('.thumbnail').__privatePreviewJob)).length,
      frames: globalThis.__visibilityFrames ?? 0 };
  })()`);
  assert.equal((await snapshot()).documentHidden, false);
  const before = previewCount();
  window.hide();
  try {
    const started = performance.now();
    while (!(await snapshot()).documentHidden && performance.now() - started < 3000) { await delay(20); }
    assert.equal((await snapshot()).documentHidden, true);
    await evaluate(window, `(() => { globalThis.__visibilityFrames = 0;
      requestAnimationFrame(() => { globalThis.__visibilityFrames++; });
      document.getElementById('next-page').click(); })()`);
    await delay(2000);
    const hidden = await snapshot(); const hiddenPreviewCalls = previewCount() - before;
    assert.equal(hidden.documentHidden, true); assert.equal(hidden.pageThree, true); assert.equal(hidden.cards, 48);
    window.show(); window.focus();
    const shown = performance.now();
    await pageReady(window, 3);
    const visible = await snapshot();
    assert.equal(visible.documentHidden, false); assert.equal(visible.pageThree, true); assert.ok(visible.valid > 0);
    const result = { hidden, visible, hiddenPreviewCalls, visiblePreviewCalls: previewCount() - before - hiddenPreviewCalls,
      revealToReadyMs: performance.now() - shown, noPageReloadForRecovery: true };
    await evaluate(window, "document.getElementById('previous-page').click()");
    await pageReady(window, 2);
    return result;
  } finally { if (!window.isDestroyed()) { window.show(); } }
}
module.exports = { measureVisibility };
