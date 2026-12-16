/* Synthetic native benchmark. All paths and credentials are parent-owned. */
'use strict';
const assert = require('node:assert/strict');
const fixturePaths = require('../bin/native-fixture-paths.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { app, BrowserWindow, ipcMain, Menu, protocol, session } = require('electron');
const repository = fs.realpathSync(path.resolve(__dirname, '..'));
const argument = name => process.argv.find(value => value.startsWith(name + '='))?.slice(name.length + 1);
const fixture = argument('--private-startup-fixture');
const profile = argument('--private-startup-profile');
const codeMode = argument('--private-startup-code') ?? 'source';
assert.ok(['source', 'compiled'].includes(codeMode));
const moduleRoot = codeMode === 'compiled' ? argument('--private-startup-module-root') : repository;
fixturePaths.requireRepository(repository);
assert.ok(path.dirname(fixture) === path.join(repository, 'tmp') && fs.realpathSync(fixture) === fixture);
assert.ok(path.dirname(profile) === fixture && fs.realpathSync(profile) === profile);
if (codeMode === 'compiled') {
  assert.equal(moduleRoot, path.join(fixture, 'compiled'));
  assert.equal(fs.realpathSync(moduleRoot), moduleRoot);
}
function productionModule(relative) {
  assert.match(relative, /^(node|interfaces)\/[a-z][a-z0-9.-]+$/);
  const filename = path.join(moduleRoot, relative + (codeMode === 'compiled' ? '.js' : '.ts'));
  assert.equal(fs.realpathSync(filename), filename);
  return require(filename);
}
for (const [key, folder] of [['appData', 'app-data'], ['userData', 'user-data'], ['sessionData', 'session-data'],
  ['temp', 'temporary'], ['crashDumps', 'crash-dumps'], ['logs', 'logs'], ['downloads', 'downloads']]) {
  const target = path.join(profile, folder); fs.mkdirSync(target, { recursive: true }); app.setPath(key, target);
}
app.on('window-all-closed', () => undefined);
protocol.registerSchemesAsPrivileged([{ scheme: 'theatrum', privileges: {
  standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true,
} }]);
if (codeMode === 'source') { require('ts-node').register({ project: path.join(repository, 'tsconfig.persistence-tests.json'),
  transpileOnly: true, preferTsExts: true, compilerOptions: { module: 'commonjs', target: 'es2022' } }); }
const { PrivateHubStore } = productionModule('node/private-hub-store');
const { PrivateHubSession } = productionModule('node/private-hub-session');
let stageProfile;
// Optional, nested attribution of the real production operations. The bounded
// read includes allocation, filesystem identity checks and cleanup, not
// just physical device I/O. Decrypt and parse are synchronous; asynchronous read
// durations can overlap. Never add these metrics together as wall-clock time.
function recordStage(target, name, started, bytes = 0) {
  const metric = target[name] ??= { calls: 0, ms: 0, bytes: 0 };
  metric.calls++; metric.ms += performance.now() - started; metric.bytes += bytes;
}
function profileStageSync(owner, key, name, byteIndex) {
  const original = owner[key];
  owner[key] = function (...args) {
    const target = stageProfile;
    if (!target) { return original.apply(this, args); }
    const started = performance.now();
    try { return original.apply(this, args); }
    finally { recordStage(target, name, started, byteIndex === undefined ? 0 : Buffer.byteLength(args[byteIndex])); }
  };
}
function profileStageAsync(owner, key, name, resultBytes = false) {
  const original = owner[key];
  owner[key] = function (...args) {
    // Capture the phase before awaiting; preview completions can cross phases.
    const target = stageProfile;
    if (!target) { return original.apply(this, args); }
    const started = performance.now();
    return (async () => {
      let bytes = 0;
      try {
        const result = await original.apply(this, args);
        if (resultBytes) { bytes = result.bytes.length; }
        return result;
      } finally { recordStage(target, name, started, bytes); }
    })();
  };
}
if (process.env.THEATRUM_STARTUP_STAGES === '1') {
  profileStageAsync(PrivateHubStore.prototype, 'readFile', 'boundedFileRead', true);
  profileStageAsync(productionModule('node/private-hub-crypto'), 'unlockPrivateHub', 'passwordUnlock');
  profileStageSync(productionModule('node/private-hub-crypto'), 'decryptPrivateHubRecord', 'authenticatedDecrypt', 3);
  profileStageSync(productionModule('node/vha-file-persistence'), 'parseVhaJson', 'catalogueParseAndSchema', 0);
}
let galleryProfile;
// Optional attribution only: patch public synchronous helpers in this synthetic
// process, never production source. Timings include wrapper overhead and nested
// calls, so use uninstrumented runs for before/after latency comparisons.
function profileSync(owner, key, label) {
  const original = owner[key];
  owner[key] = function (...args) {
    const target = galleryProfile;
    if (!target) { return original.apply(this, args); }
    const started = performance.now();
    try { return original.apply(this, args); }
    finally {
      const metric = target[label] ??= { calls: 0, ms: 0 };
      metric.calls++; metric.ms += performance.now() - started;
    }
  };
}
if (process.env.THEATRUM_STARTUP_PROFILE_GALLERY === '1') {
  profileSync(require('node:crypto'), 'randomBytes', 'randomBytes');
  profileSync(productionModule('node/private-hub-metadata'), 'privateVideoRevision', 'metadataRevision');
  profileSync(productionModule('node/private-hub-metadata'), 'privateVideoMetadataEditable', 'metadataEditable');
  profileSync(productionModule('interfaces/media-locations'), 'getImageLocations', 'imageLocations');
  profileSync(productionModule('interfaces/theatrum-protocol'), 'createTheatrumMediaUrl', 'mediaUrls');
  profileSync(String.prototype, 'toLocaleLowerCase', 'searchLowercase');
}
const { PrivateHubBrowser } = productionModule('node/private-hub-browser');
const { writePrivateHubCatalogue, writePrivateHubPreview } = productionModule('node/private-hub-catalogue');
const { NewImageElement } = productionModule('interfaces/final-object.interface');
const { getMediaToolPath } = productionModule('node/media-tool-paths');
let configuration;
let ready;
let stage = 'configuration';
let hub;
let capsule;
let failureDiagnostic;
let memoryProbe;
let imageDiagnostic;
let cycleIndex = 0;
const seenSessions = new WeakSet();
const configured = new Promise(resolve => { ready = resolve; });
process.on('message', message => { if (message?.type === 'configuration') { configuration = message; ready(); } });
const send = message => new Promise((resolve, reject) => process.send(message, error => error ? reject(error) : resolve()));
function setStage(value) { stage = value; process.send({ type: 'progress', stage }); }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const evaluate = (window, code) => window.webContents.executeJavaScript(code, true);
let activeMetrics;
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => handle(channel, async (...args) => {
  if (!['private-gallery-list', 'private-gallery-detail'].includes(channel)) { return listener(...args); }
  const target = activeMetrics;
  target.activeLists++; target.maxActiveLists = Math.max(target.maxActiveLists, target.activeLists);
  const started = performance.now();
  const readBefore = target.readCatalogueMs;
  const profile = configuration.profileGallery ? {} : undefined;
  galleryProfile = profile;
  let result;
  try { result = await listener(...args); }
  finally { galleryProfile = undefined; target.activeLists--; }
  const destination = channel === 'private-gallery-list' ? target.lists : target.details;
  destination.push({ totalMs: performance.now() - started, readCatalogueMs: target.readCatalogueMs - readBefore,
    ...(profile ? { profile } : {}) });
  if (!target.allowRevocation) { assert.equal(result.status, 'ready'); }
  return result;
});
const readCatalogue = PrivateHubSession.prototype.readCatalogue;
PrivateHubSession.prototype.readCatalogue = async function (...args) {
  const started = performance.now();
  const profile = galleryProfile;
  galleryProfile = undefined;
  try { return await readCatalogue.apply(this, args); }
  finally {
    galleryProfile = profile;
    if (activeMetrics) { activeMetrics.readCatalogueMs += performance.now() - started; activeMetrics.catalogueReads++; }
  }
};
const preview = PrivateHubSession.prototype.createPreviewResponse;
PrivateHubSession.prototype.createPreviewResponse = async function (...args) {
  const started = performance.now();
  const target = activeMetrics;
  if (target) { target.activePreviews++; target.maxActivePreviews = Math.max(target.maxActivePreviews, target.activePreviews); }
  try { return await preview.apply(this, args); }
  finally { if (target) { target.activePreviews--; target.previewResponseMs.push(performance.now() - started); } }
};

// Instrument a copied static gallery script only. Production preload, bridge,
// store, protocol, admission and cancellation behavior are unchanged.
const rendererProbe = `(() => {
  const probe = globalThis.__startupProbe = { epoch: performance.now(), firstCardMs: 0, firstImageMs: 0, loads: 0, errors: 0 };
  new MutationObserver(() => {
    if (!probe.firstCardMs && document.querySelector('#gallery-grid .video-card')) probe.firstCardMs = performance.now() - probe.epoch;
  }).observe(document.getElementById('gallery-grid'), { childList: true });
  document.addEventListener('error', event => {
    if (event.target instanceof HTMLImageElement && event.target.closest('#gallery-grid')) probe.errors++;
  }, true);
  document.addEventListener('load', event => {
    if (event.target instanceof HTMLImageElement && event.target.closest('#gallery-grid')) {
      if (!probe.firstImageMs) probe.firstImageMs = performance.now() - probe.epoch;
      probe.loads++;
    }
  }, true);
})();\n`;

async function seed(size, password, marker) {
  const catalogue = { addTags: [], removeTags: [], hubName: marker, version: 3, numOfFolders: 100,
    images: Array.from({ length: size }, (_, index) => ({ ...NewImageElement(), hash: 'startup-video-' + index,
      fileName: 'synthetic-' + index + '.mp4', cleanName: 'Synthetic archive ' + String(index).padStart(6, '0'),
      partialPath: '/folder-' + (index % 100), screens: 3, duration: 120 + index % 3600, width: 1920, height: 1080, fileSize: 10000000 + index,
      locations: [{ inputSource: 0, partialPath: '/folder-' + (index % 100), fileName: 'synthetic-' + index + '.mp4' }],
      birthtime: 1700000000000, mtime: 1700000000000, index, uuid: 'synthetic-' + index,
      tags: ['Synthetic', 'Collection > Group ' + (index % 20)], notes: marker,
      stars: index % 5 ? 0.5 : 5.5, dateAdded: 1700000000000 + index, lastPlayed: index % 3 ? 0 : 1700000000000 + index })),
    inputDirs: { 0: { path: path.join(fixture, 'synthetic-source'), watch: false } },
    screenshotSettings: { clipHeight: 144, clipSnippetLength: 1, clipSnippets: 1, fixed: true, height: 144, n: 3 } };
  const store = await PrivateHubStore.create(path.join(fixture, 'hub-' + size), password);
  let jpeg;
  try {
    await writePrivateHubCatalogue(store, catalogue);
    const encoded = spawnSync(getMediaToolPath('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'testsrc2=size=256x144', '-frames:v', '1', '-threads', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'],
    { cwd: repository, timeout: 15000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(encoded.status, 0);
    const comment = Buffer.from(marker); const header = Buffer.alloc(4);
    header.writeUInt16BE(0xfffe); header.writeUInt16BE(comment.length + 2, 2);
    jpeg = Buffer.concat([encoded.stdout.subarray(0, 2), header, comment, encoded.stdout.subarray(2)]);
    for (let index = 0; index < configuration.previewCount; index++) { await writePrivateHubPreview(store, 'thumbnail', 'startup-video-' + index, jpeg); }
    const activation = Buffer.from(JSON.stringify({ format: 'theatrum-private-hub-activation', version: 1, hubId: store.hubId }));
    await store.writeNewRecord('session:activation', activation); activation.fill(0);
    return { catalogueBytes: Buffer.byteLength(JSON.stringify(catalogue)), thumbnailBytes: jpeg.length };
  } finally { jpeg?.fill(0); await store.lock(); }
}

async function pageReady(window, page) {
  const start = performance.now();
  while (performance.now() - start < 90000) {
    const state = await evaluate(window, `(() => {
      const grid = document.getElementById('gallery-grid');
      const viewport = document.getElementById('gallery-content').getBoundingClientRect();
      const visible = [...grid.querySelectorAll('.video-card')].filter(card => {
        const box = card.getBoundingClientRect(); return box.bottom > viewport.top && box.top < viewport.bottom;
      });
      return document.getElementById('page-label').textContent.startsWith('Page ${page} of ')
        && grid.querySelectorAll('.video-card').length === 48 && visible.length > 0
        && visible.every(card => { const image = card.querySelector('img'); return !image.hidden && image.complete && image.naturalWidth === 256; });
    })()`);
    if (state) {
      return evaluate(window, `(async () => {
        const probe = globalThis.__startupProbe;
        const viewport = document.getElementById('gallery-content').getBoundingClientRect();
        const images = [...document.querySelectorAll('#gallery-grid .video-card')].filter(card => {
          const box = card.getBoundingClientRect(); return box.bottom > viewport.top && box.top < viewport.bottom;
        }).map(card => card.querySelector('img'));
        await Promise.all(images.map(image => image.decode()));
        const visibleDecodedMs = performance.now() - probe.epoch;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const timings = performance.getEntriesByType('resource').filter(entry => entry.initiatorType === 'img' && entry.startTime >= probe.epoch);
        return { firstCardMs: probe.firstCardMs, firstImageMs: probe.firstImageMs, visibleDecodedMs,
          paintOpportunityMs: performance.now() - probe.epoch, visibleImages: images.length, loadedImages: probe.loads,
          resourceTimingAvailable: timings.length > 0, resourceCount: timings.length,
          resourceTotalMs: timings.reduce((sum, entry) => sum + entry.duration, 0),
          resourceMaxMs: Math.max(0, ...timings.map(entry => entry.duration)) };
      })()`);
    }
    await delay(5);
  }
  // A failed synthetic run reports only counts/booleans, never DOM text,
  // catalogue values, URLs, paths, credentials or native error messages.
  failureDiagnostic = await evaluate(window, `(() => {
    const probe = globalThis.__startupProbe;
    const grid = document.getElementById('gallery-grid');
    const content = document.getElementById('gallery-content');
    const cards = [...(grid?.querySelectorAll('.video-card') ?? [])];
    const images = cards.map(card => card.querySelector('img')).filter(Boolean);
    const viewport = content?.getBoundingClientRect();
    const visible = viewport ? cards.filter(card => {
      const box = card.getBoundingClientRect(); return box.bottom > viewport.top && box.top < viewport.bottom;
    }).map(card => card.querySelector('img')).filter(Boolean) : [];
    return { page: ${page}, probePresent: Boolean(probe), gridPresent: Boolean(grid), contentPresent: Boolean(content),
      pageMatches: Boolean(document.getElementById('page-label')?.textContent.startsWith('Page ${page} of ')),
      cards: cards.length, images: images.length, visible: visible.length,
      complete: images.filter(image => image.complete).length, hidden: images.filter(image => image.hidden).length,
      valid: images.filter(image => image.naturalWidth === 256).length,
      validVisible: visible.filter(image => !image.hidden && image.complete && image.naturalWidth === 256).length,
      loads: probe?.loads ?? 0, errors: probe?.errors ?? 0,
      statusPresent: Boolean(document.getElementById('gallery-status')?.textContent),
      nextDisabled: Boolean(document.getElementById('next-page')?.disabled) };
  })()`);
  failureDiagnostic.listCalls = activeMetrics?.lists.length ?? 0;
  failureDiagnostic.catalogueReads = activeMetrics?.catalogueReads ?? 0;
  failureDiagnostic.previewRequests = activeMetrics?.previewResponseMs.length ?? 0;
  if (stageProfile) { failureDiagnostic.stages = stageProfile; }
  throw new Error('Gallery readiness timeout.');
}

// Cache manipulation is restricted to this generated encrypted fixture. The
// helper touches no plaintext, keys, production files or global cache policy.
// It probes file-data page residency, not SSD/controller or cold-boot state.
function cacheProbe(size) {
  if (!configuration.cacheCondition) { return undefined; }
  assert.ok(['cold', 'warm'].includes(configuration.cacheCondition));
  const helper = path.join(repository, 'tmp', 'private-cold-cache-stage', 'private-startup-cache');
  assert.equal(configuration.cacheHelper, helper); assert.equal(fs.realpathSync(helper), helper);
  const directory = path.join(fixture, 'hub-' + size);
  assert.equal(fs.realpathSync(directory), directory);
  const groups = { catalogue: [], previews: [], activation: [], header: [] };
  const names = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    assert.equal(entry.isFile(), true, 'Synthetic hub entries must be regular files.');
    const stat = fs.lstatSync(path.join(directory, entry.name));
    assert.equal(stat.nlink, 1);
    if (entry.name === '.private-startup-synthetic') { continue; }
    if (entry.name === '.private-hub.lock') { assert.equal(stat.size, 0); continue; }
    let group;
    if (entry.name === 'private-hub.json') { group = 'header'; }
    else {
      assert.match(entry.name, /^[a-f0-9]{64}\.sealed$/);
      if (stat.size > 256 * 1024) { group = 'catalogue'; }
      else if (stat.size === configuration.thumbnailBytes + 36) { group = 'previews'; }
      else { assert.ok(stat.size <= 548); group = 'activation'; }
    }
    groups[group].push(names.length); names.push(entry.name);
  }
  assert.equal(groups.catalogue.length, 1); assert.equal(groups.previews.length, 96);
  assert.equal(groups.activation.length, 1); assert.equal(groups.header.length, 1);
  return operation => {
    assert.ok(['inspect', 'evict', 'warm'].includes(operation));
    const started = performance.now();
    const execution = spawnSync(helper, [operation, directory, ...names], {
      cwd: repository, timeout: 30000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const helperMs = performance.now() - started;
    assert.equal(execution.status, 0, 'Synthetic cache helper failed.');
    const measured = JSON.parse(execution.stdout.toString('utf8'));
    assert.equal(measured.operation, operation); assert.equal(measured.files.length, names.length);
    assert.ok(Number.isSafeInteger(measured.pageSize) && measured.pageSize > 0);
    for (const [index, file] of measured.files.entries()) {
      assert.equal(file.index, index);
      for (const key of ['bytes', 'pages', 'residentBefore', 'residentAfter']) {
        assert.ok(Number.isSafeInteger(file[key]) && file[key] >= 0);
      }
      assert.equal(file.pages, Math.ceil(file.bytes / measured.pageSize));
      assert.ok(file.residentBefore <= file.pages && file.residentAfter <= file.pages);
    }
    const summarize = indexes => indexes.reduce((value, index) => {
      const file = measured.files[index]; value.files++; value.bytes += file.bytes; value.pages += file.pages;
      value.residentBefore += file.residentBefore; value.residentAfter += file.residentAfter;
      return value;
    }, { files: 0, bytes: 0, pages: 0, residentBefore: 0, residentAfter: 0 });
    const all = summarize(names.map((_, index) => index));
    assert.equal(all.bytes, measured.totalBytes); assert.equal(all.residentAfter, measured.residentAfter);
    return { helperMs, pageSize: measured.pageSize, all,
      ...Object.fromEntries(Object.entries(groups).map(([name, indexes]) => [name, summarize(indexes)])) };
  };
}

async function measure(size, password, appDirectory, reopening) {
  imageDiagnostic?.startCycle();
  const target = activeMetrics = { lists: [], details: [], readCatalogueMs: 0, catalogueReads: 0, previewResponseMs: [],
    activePreviews: 0, maxActivePreviews: 0, activeLists: 0, maxActiveLists: 0, allowRevocation: false };
  const phase = suffix => (reopening ? 'reopen' : 'first') + suffix;
  const stages = configuration.measureStages ? { unlock: {}, initialGallery: {}, nextPage: {}, selectedDetail: {} } : undefined;
  const probe = cacheProbe(size);
  const cache = probe ? { forcedCold: !reopening && configuration.cacheCondition === 'cold',
    forcedWarm: !reopening && configuration.cacheCondition === 'warm' } : undefined;
  if (probe) {
    if (!reopening) { cache.preparation = probe(configuration.cacheCondition === 'cold' ? 'evict' : 'warm'); }
    // A second, fresh helper process independently verifies the resulting cache
    // state immediately before unlock. Reopen is observed without manipulation.
    cache.beforeUnlock = probe('inspect');
    if (cache.forcedCold) { assert.equal(cache.beforeUnlock.all.residentAfter, 0); }
    if (cache.forcedWarm) { assert.equal(cache.beforeUnlock.all.residentAfter, cache.beforeUnlock.all.pages); }
  }
  hub = new PrivateHubSession({ confirmCatalogueRecovery: async () => { throw new Error('Healthy fixture must not recover.'); } });
  stageProfile = stages?.unlock;
  memoryProbe?.setPhase(phase('Unlock'));
  const start = performance.now();
  let opened = await hub.unlock(path.join(fixture, 'hub-' + size), password);
  const unlockMs = performance.now() - start;
  assert.equal(opened.catalogue.images.length, size);
  const generation = opened.generation;
  // Match the real opening coordinator: retain the generation, not its temporary
  // decrypted catalogue result. Do not force GC or alter production ownership.
  opened = undefined;
  await memoryProbe?.checkpoint(phase('Unlock'));
  stageProfile = undefined;
  if (probe) { cache.afterUnlock = probe('inspect'); }
  stageProfile = stages?.initialGallery;
  memoryProbe?.setPhase(phase('Gallery'));
  const browserStart = performance.now();
  capsule = await PrivateHubBrowser.create({ hub, generation, appDirectory });
  const browserReadyMs = performance.now() - browserStart;
  let windows = BrowserWindow.getAllWindows(); assert.equal(windows.length, 1);
  let window = windows[0]; windows = undefined;
  let isolated = window.webContents.session;
  assert.equal(seenSessions.has(isolated), false); seenSessions.add(isolated);
  assert.notEqual(isolated, session.defaultSession);
  assert.equal(isolated.isPersistent(), false); assert.equal(isolated.storagePath, null);
  if (configuration.keepVisible) { window.setAlwaysOnTop(true); }
  capsule.show();
  const initial = await pageReady(window, 1);
  const firstPageAfterUnlockMs = performance.now() - browserStart;
  const previewsBefore = target.previewResponseMs.length;
  await memoryProbe?.checkpoint(phase('Gallery'));
  stageProfile = undefined;
  if (probe) { cache.beforeNextPage = probe('inspect'); }
  stageProfile = stages?.nextPage;
  await evaluate(window, `(() => { const probe = globalThis.__startupProbe;
    Object.assign(probe, { epoch: performance.now(), firstCardMs: 0, firstImageMs: 0, loads: 0, errors: 0 });
    performance.clearResourceTimings(); document.getElementById('next-page').click(); })()`);
  const next = await pageReady(window, 2);
  assert.equal(target.lists.length, 2); assert.equal(target.catalogueReads, 1);
  const cacheBytes = await isolated.getCacheSize(); assert.equal(cacheBytes, 0);
  const result = { unlockMs, browserReadyMs, firstPageAfterUnlockMs, initial, next,
    lists: target.lists.map(item => ({ ...item, projectionAndSelectionMs: item.totalMs - item.readCatalogueMs })),
    catalogueReads: target.catalogueReads, readCatalogueMs: target.readCatalogueMs,
    previewRequests: target.previewResponseMs.length, firstPagePreviewRequests: previewsBefore,
    previewResponseTotalMs: target.previewResponseMs.reduce((sum, value) => sum + value, 0),
    previewResponseMaxMs: Math.max(0, ...target.previewResponseMs), cacheBytes, freshSession: true,
    ...(stages ? { stages } : {}), ...(cache ? { cache } : {}) };
  if (configuration.measureDetails) {
    stageProfile = stages?.selectedDetail;
    const readsBefore = target.catalogueReads;
    const started = performance.now();
    await evaluate(window, "document.querySelector('#gallery-grid .video-card').click()");
    let ready = false;
    while (performance.now() - started < 90000) {
      ready = await evaluate(window, `(() => {
        const notes = document.getElementById('details-notes');
        return !document.getElementById('details-panel').hidden && !document.getElementById('details-content').hidden
          && document.getElementById('details-title').textContent === 'Synthetic archive 000048'
          && notes.value === ${JSON.stringify(configuration.marker)} && !notes.readOnly;
      })()`);
      if (ready) { break; }
      await delay(5);
    }
    assert.equal(ready, true);
    await evaluate(window, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    assert.equal(target.details.length, 1); assert.equal(target.catalogueReads - readsBefore, 1);
    result.selectedDetail = { paintOpportunityMs: performance.now() - started,
      catalogueReads: target.catalogueReads - readsBefore, ...target.details[0],
      preparationMs: target.details[0].totalMs - target.details[0].readCatalogueMs };
  }
  stageProfile = undefined;
  if (configuration.visibilityDiagnostic) {
    result.visibilityDiagnostic = await require('./private-visibility-probe.cjs').measureVisibility({ window, evaluate, delay, pageReady,
      previewCount: () => target.previewResponseMs.length });
  }
  if (configuration.admissionDiagnostic) {
    result.admissionDiagnostic = await require('./private-admission-probe.cjs').measureAdmissionRetry({
      window, evaluate, delay, pageReady, hub, imageDiagnostic,
    });
  }
  if (configuration.retryInterruption) {
    result.retryNavigation = await require('./private-retry-interruption-probe.cjs').measureRetryInterruption({
      mode: 'navigation', retryDelay: (cycleIndex + (configuration.retryStartWith600 ? 1 : 0)) % 2 ? 600 : 300, sourcePage: 3,
      window, evaluate, delay, pageReady, hub, generation, imageDiagnostic, capsule, ipcMain, metrics: target,
    });
  }
  if (configuration.measurePaging) {
    memoryProbe?.setPhase(phase('Paging'));
    if (configuration.pagingSort === 'name') {
      // Same real controls and sorted synthetic identities, with the name
      // collator path enabled. Setup is excluded from burst list statistics.
      await evaluate(window, "(() => { const sort = document.getElementById('gallery-sort'); sort.value = 'name'; sort.dispatchEvent(new Event('change', { bubbles: true })); })()");
      await pageReady(window, 1);
      await evaluate(window, "document.getElementById('next-page').click()");
      await pageReady(window, 2);
    }
    const listsBefore = target.lists.length;
    const readsBefore = target.catalogueReads;
    const previewsBeforePaging = target.previewResponseMs.length;
    result.rapidPaging = await require('./private-paging-probe.cjs').measureRapidPaging({ window, evaluate, delay, pageReady });
    result.rapidPaging.nameSort = configuration.pagingSort === 'name';
    const listTimes = target.lists.slice(listsBefore).map(item => item.totalMs).sort((a, b) => a - b);
    result.rapidPaging.mainLists = { count: listTimes.length, totalMs: listTimes.reduce((a, b) => a + b, 0),
      maxMs: Math.max(0, ...listTimes), p95Ms: listTimes[Math.max(0, Math.ceil(listTimes.length * 0.95) - 1)] ?? 0,
      catalogueReads: target.catalogueReads - readsBefore, maxActive: target.maxActiveLists };
    result.rapidPaging.previewConstruction = { count: target.previewResponseMs.length - previewsBeforePaging,
      maxActive: target.maxActivePreviews };
    assert.equal(result.rapidPaging.mainLists.catalogueReads, 0);
    await memoryProbe?.checkpoint(phase('Paging'));
  }
  if (configuration.measurePaging || memoryProbe) {
    memoryProbe?.setPhase(phase('Settled'));
    await delay(2000);
    if (memoryProbe) { result.settledMemory = await memoryProbe.checkpoint(phase('Settled')); }
  }
  if (imageDiagnostic) {
    result.imageDiagnostic = { main: imageDiagnostic.snapshot(),
      renderer: await evaluate(window, 'globalThis.__privateImageDiagnostic.snapshot()') };
  }
  memoryProbe?.setPhase(phase('Lock'));
  // Retire a newly requested page through the real window/session disposal.
  // This cancellation check is separate from settled paging latency.
  target.allowRevocation = true;
  let closeStart;
  if (configuration.retryInterruption) {
    closeStart = performance.now();
    result.retryLock = await require('./private-retry-interruption-probe.cjs').measureRetryInterruption({
      mode: 'lock', retryDelay: (cycleIndex + (configuration.retryStartWith600 ? 1 : 0)) % 2 ? 600 : 300, sourcePage: result.rapidPaging.finalPage + 1,
      window, evaluate, delay, pageReady, hub, generation, imageDiagnostic, capsule, ipcMain, metrics: target,
    });
    // The actual Lock button and native handler already completed disposal.
    await hub.close();
  } else {
    if (configuration.measurePaging) {
      await evaluate(window, "(() => { const next = document.getElementById('next-page'); const previous = document.getElementById('previous-page'); (next.disabled ? previous : next).click(); })()");
    }
    closeStart = performance.now();
    await capsule.close(); await hub.close();
  }
  if (configuration.measurePaging || memoryProbe) {
    result.close = { ms: performance.now() - closeStart,
      ...(configuration.retryInterruption ? { includesRetryDiagnostic: true } : {}), activeListHandlers: target.activeLists,
      activePreviewConstructions: target.activePreviews, windowDestroyed: window.isDestroyed() };
    assert.equal(target.activeLists, 0); assert.equal(target.activePreviews, 0);
  }
  assert.equal(window.isDestroyed(), true); assert.equal(await isolated.getCacheSize(), 0);
  // Retain only numeric observations; do not keep closed capsules/windows/sessions
  // alive through idle sampling. Production deny handlers stay untouched.
  capsule = undefined; hub = undefined; window = undefined; isolated = undefined; activeMetrics = undefined;
  await memoryProbe?.checkpoint(phase('Lock'));
  if (configuration.measurePaging || memoryProbe) {
    memoryProbe?.setPhase(phase('Locked'));
    await delay(2000);
    if (memoryProbe) { result.lockedMemory = await memoryProbe.checkpoint(phase('Locked')); }
  }
  return result;
}

async function run() {
  await configured;
  const { size, seed: seeding, marker, password } = configuration;
  assert.ok([1000, 10000, 100000].includes(size));
  assert.equal(configuration.previewCount, configuration.measurePaging ? 960 : 96);
  assert.ok(Number.isInteger(configuration.reopenCount) && configuration.reopenCount >= 1 && configuration.reopenCount <= 24);
  assert.ok(configuration.reopenCount <= 4 || (codeMode === 'compiled' && configuration.measureMemory && configuration.measurePaging));
  assert.ok(Number.isInteger(configuration.finalIdleSeconds) && configuration.finalIdleSeconds >= 0 && configuration.finalIdleSeconds <= 30 && configuration.finalIdleSeconds % 5 === 0);
  assert.ok(!configuration.finalIdleSeconds || configuration.measureMemory);
  assert.match(marker, /^STARTUP_PRIVATE_CANARY_[a-f0-9]{48}$/);
  await app.whenReady();
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Synthetic benchmark', submenu: [{ role: 'quit' }] }]));
  if (seeding) { setStage('seed'); return seed(size, password, marker); }
  if (configuration.imageDiagnostic) {
    imageDiagnostic = require('./private-image-diagnostic.cjs').installImageDiagnostic({ Session: PrivateHubSession,
      catalogue: productionModule('node/private-hub-catalogue'), crypto: productionModule('node/private-hub-crypto') });
  }
  let defaultRequests = 0;
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (details.url.startsWith('theatrum:')) { defaultRequests++; } callback({ cancel: true });
  });
  const appDirectory = path.join(profile, 'static-gallery'); fs.mkdirSync(appDirectory);
  for (const name of ['index.html', 'gallery.css', 'gallery.js']) {
    const bytes = fs.readFileSync(path.join(repository, 'private-gallery', name));
    fs.writeFileSync(path.join(appDirectory, name), name === 'gallery.js' ? rendererProbe + (configuration.imageDiagnostic ? require('./private-image-diagnostic.cjs').rendererProbe : '') + (configuration.retryInterruption ? require('./private-retry-timer-probe.cjs').rendererProbe : '') + (configuration.measurePaging ? require('./private-paging-probe.cjs').rendererProbe : '') + bytes.toString('utf8') : bytes);
  }
  if (configuration.measureMemory) {
    memoryProbe = require('./private-performance-probe.cjs').createPerformanceProbe(app);
    memoryProbe.setPhase('baseline'); await delay(500); await memoryProbe.checkpoint('baseline');
  }
  setStage('first-open'); const first = await measure(size, password, appDirectory, false);
  await send({ type: 'cycle', index: cycleIndex++, result: first });
  setStage('warm-reopen'); const reopened = await measure(size, password, appDirectory, true);
  await send({ type: 'cycle', index: cycleIndex++, result: reopened });
  const additionalReopens = [];
  for (let index = 1; index < configuration.reopenCount; index++) {
    setStage(['third-open', 'fourth-open', 'fifth-open'][index - 1] ?? 'repeated-open');
    const cycle = await measure(size, password, appDirectory, true);
    additionalReopens.push(cycle);
    await send({ type: 'cycle', index: cycleIndex++, result: cycle });
  }
  const finalIdle = [];
  if (configuration.finalIdleSeconds) {
    setStage('final-idle');
    for (let elapsed = 5; elapsed <= configuration.finalIdleSeconds; elapsed += 5) {
      await delay(5000);
      assert.equal(BrowserWindow.getAllWindows().length, 0);
      finalIdle.push({ requestedIdleSeconds: elapsed, memory: await memoryProbe.checkpoint('reopenLocked') });
    }
  }
  assert.equal(defaultRequests, 0);
  const memory = memoryProbe?.finish();
  if (memory) { assert.equal(memory.passed, true); }
  return { first, reopened, additionalReopens, finalIdle, defaultRequests, ...(memory ? { memory } : {}) };
}
run().then(async result => {
  const loaded = Object.keys(require.cache);
  const typescriptSources = loaded.filter(name => name.endsWith('.ts')).length;
  const compilerModules = loaded.filter(name => /[\\/]node_modules[\\/](ts-node|typescript)[\\/]/.test(name)).length;
  const compiledModules = loaded.filter(name => name.startsWith(moduleRoot + path.sep) && name.endsWith('.js')).length;
  if (codeMode === 'compiled') { assert.equal(typescriptSources, 0); assert.equal(compilerModules, 0); assert.ok(compiledModules > 0); }
  else { assert.ok(typescriptSources > 0); assert.ok(compilerModules > 0); }
  const runtime = Object.fromEntries(['electron', 'node', 'chrome', 'v8'].map(name =>
    [name, process.versions[name].split(/[.\-]/).slice(0, 4).map(Number)]));
  await send({ type: 'result', result: { ...result, runtime, moduleProof: {
    compiled: codeMode === 'compiled', typescriptSources, compilerModules, compiledModules,
  } } }); app.exit(0);
}).catch(async error => {
  try { memoryProbe?.finish(); } catch { /* Keep failure reporting generic. */ }
  if (error?.diagnostic) { failureDiagnostic = error.diagnostic; }
  if (failureDiagnostic) {
    const failedWindow = BrowserWindow.getAllWindows()[0];
    failureDiagnostic.windowVisible = Boolean(failedWindow && !failedWindow.isDestroyed() && failedWindow.isVisible());
    failureDiagnostic.windowFocused = Boolean(failedWindow && !failedWindow.isDestroyed() && failedWindow.isFocused());
  }
  const line = Number(String(error?.stack).match(/private-startup-native\.cjs:(\d+):/)?.[1] ?? 0);
  try { await capsule?.close(); await hub?.close(); } catch { /* Parent preserves the synthetic fixture. */ }
  await send({ type: 'failed', line, stage, cycleIndex, ...(failureDiagnostic ? { diagnostic: failureDiagnostic } : {}) }).catch(() => undefined); app.exit(1);
});
