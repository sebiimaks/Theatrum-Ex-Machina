/* Synthetic full-host packaged memory measurement. Never shipped. */
'use strict';
const assert = require('node:assert/strict');
const fixturePaths = require('../bin/native-fixture-paths.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, session, webContents } = require('electron');
const { createPerformanceProbe } = require('./private-performance-probe.cjs');
const { rendererProbe: pagingProbe, measureRapidPaging } = require('./private-paging-probe.cjs');

const repository = fs.realpathSync(path.resolve(__dirname, '..'));
const fixture = process.argv.find(value => value.startsWith('--private-package-fixture='))?.slice('--private-package-fixture='.length);
fixturePaths.requireRepository(repository);
assert.equal(process.cwd(), repository);
assert.ok(fixture && path.dirname(fixture) === path.join(repository, 'tmp') && fs.realpathSync(fixture) === fixture);
const resources = path.join(fixture, 'Private package fixture.app', 'Contents', 'Resources');
const archive = path.join(resources, 'payload.asar');
assert.equal(app.isPackaged, true);
assert.equal(process.resourcesPath, resources);
for (const [key, name] of [['appData', 'app-data'], ['userData', 'user-data'], ['sessionData', 'session-data'],
  ['temp', 'temporary'], ['crashDumps', 'crash-dumps'], ['logs', 'logs'], ['downloads', 'downloads']]) {
  const directory = path.join(fixture, 'profile', name);
  fs.mkdirSync(directory, { recursive: true }); app.setPath(key, directory);
}
const settingsDirectory = path.join(fixture, 'profile', 'settings');
fs.mkdirSync(settingsDirectory, { recursive: true });
process.env.PORTABLE_EXECUTABLE_DIR = settingsDirectory;
delete process.env.THEATRUM_PACKAGED_SMOKE_TEST;
const cataloguePath = path.join(fixture, 'ordinary-hub', 'Synthetic.scaena');
const sourceDirectory = path.join(fixture, 'ordinary-source');
const encryptedDirectory = path.join(fixture, 'encrypted-hub');
assert.equal(fs.realpathSync(cataloguePath), cataloguePath);
assert.equal(fs.realpathSync(encryptedDirectory), encryptedDirectory);

let configuration;
let resolveConfiguration;
const configured = new Promise(resolve => { resolveConfiguration = resolve; });
let normalWindow;
let ordinaryMenu;
let probe;
let stage = 'configuration';
let allowFinalQuit = false;
let finalChecksComplete = false;
let resolveFinalQuit;
const finalQuit = new Promise(resolve => { resolveFinalQuit = resolve; });
let recentDocuments = 0;
const seenSessions = new WeakSet();
let privateSessions = 0;
const retiredRendererPids = new Set();
// Numeric process identities do not retain sessions, windows or renderer state.
const observedProcesses = new Map();
function observeOwnedProcesses() {
  for (const item of app.getAppMetrics()) {
    assert.ok(Number.isSafeInteger(item.pid) && item.pid > 1);
    assert.ok(Number.isFinite(item.creationTime) && item.creationTime >= 0);
    const previous = observedProcesses.get(item.pid);
    assert.ok(previous === undefined || previous === 0 || previous === item.creationTime);
    observedProcesses.set(item.pid, item.creationTime);
  }
  for (const pid of retiredRendererPids) {
    if (!observedProcesses.has(pid)) { observedProcesses.set(pid, 0); }
  }
  assert.ok(observedProcesses.size <= 100);
}
const lifecycle = { beforeQuit: 0, suspend: 0, lockScreen: 0, shutdown: 0,
  normalClosed: 0, normalRendererGone: 0, normalRendererReason: 0, quitSource: 0, quitLine: 0 };
// Fixed source IDs only; never emit an exception, private URL or raw stack.
const quitSources = ['main.js', 'private-application-transition.js', 'private-application-workspace.js',
  'private-hub-browser.js', 'private-hub-workspace.js', 'private-package-memory-native.cjs'];
app.on('before-quit', () => {
  lifecycle.beforeQuit++;
  lifecycle.quitSource = 0; lifecycle.quitLine = 0;
  for (const frame of (new Error().stack ?? '').split('\n').slice(2)) {
    const match = frame.match(/\/([a-z-]+\.(?:js|cjs)):(\d+):\d+/);
    const source = match ? quitSources.indexOf(match[1]) : -1;
    if (source >= 0) { lifecycle.quitSource = source + 1; lifecycle.quitLine = Number(match[2]); break; }
  }
});
// Bounded weak handles only. Never fetch retired partitions again or hold a
// dereferenced wrapper across a task/await. Observation is once per idle period.
const observedWrappers = [];
function listenerCounts() {
  const total = emitter => emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0);
  return { appTotal: total(app), appBeforeQuit: app.listenerCount('before-quit'),
    powerTotal: total(powerMonitor), powerSuspend: powerMonitor.listenerCount('suspend'),
    powerLockScreen: powerMonitor.listenerCount('lock-screen'), powerShutdown: powerMonitor.listenerCount('shutdown'),
    ipcEventTotal: total(ipcMain), ipcPasswordCancel: ipcMain.listenerCount('private-password-cancel'),
    normalWindowTotal: total(normalWindow), normalContentsTotal: total(normalWindow.webContents) };
}
function retiredWrapperCounts() {
  const result = { observed: observedWrappers.length, promptSessions: 0, gallerySessions: 0,
    windows: 0, contents: 0, menus: 0, promptWindows: 0, galleryWindows: 0,
    promptContents: 0, galleryContents: 0, promptMenus: 0, galleryMenus: 0 };
  for (const item of observedWrappers) {
    // Each weak target is tested once in this synchronous job, after memory.
    const kind = item.prompt ? 'prompt' : 'gallery';
    if (item.session.deref() !== undefined) { result[kind + 'Sessions']++; }
    if (item.window.deref() !== undefined) { result.windows++; result[kind + 'Windows']++; }
    if (item.contents.deref() !== undefined) { result.contents++; result[kind + 'Contents']++; }
    if (item.menu.deref() !== undefined) { result.menus++; result[kind + 'Menus']++; }
  }
  return result;
}
const send = value => new Promise((resolve, reject) => process.send(value, error => error ? reject(error) : resolve()));
process.on('message', message => {
  if (message?.type === 'configuration' && !configuration) { configuration = message; resolveConfiguration(); }
});
function setStage(value) {
  assert.match(value, /^[a-z-]{1,50}$/);
  stage = value;
  if (process.connected) { process.send({ type: 'stage', stage }); }
}
async function fail(error) {
  // Native exceptions and assertion messages may contain paths or credentials.
  const line = [...(error?.stack ?? '').matchAll(/private-package-memory-native\.cjs:(\d+):/g)][0]?.[1];
  try {
    if (error?.diagnostic) { validateMetrics(error.diagnostic); }
    await send({ type: 'failure', stage, line: line ? Number(line) : 0,
      ...(error?.diagnostic ? { diagnostic: error.diagnostic } : {}) });
  } catch { /* Parent already stopped. */ }
  app.exit(1);
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const evaluate = (window, code) => window.webContents.executeJavaScript(code, true);
async function until(predicate, timeoutMs = 90_000) {
  const started = performance.now();
  while (performance.now() - started < timeoutMs) {
    if (await predicate()) { return; }
    await delay(10);
  }
  assert.fail('Packaged memory fixture did not reach the required state.');
}
async function waitDom(window, code) {
  await until(async () => { try { return await evaluate(window, code); } catch { return false; } });
}
async function privateWindow(surface) {
  let found;
  await until(async () => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window === normalWindow || window.isDestroyed()) { continue; }
      try {
        if (await evaluate(window, `typeof globalThis.${surface} === 'object'`)) { found = window; return true; }
      } catch { /* Initial navigation is still pending. */ }
    }
    return false;
  });
  return found;
}
async function keepVisible(window) {
  // Visibility affects lazy images and RAF. This fixture-only window placement
  // leaves production background throttling and image scheduling unchanged.
  window.setAlwaysOnTop(true); window.show(); window.focus();
  await waitDom(window, 'document.hasFocus() && !document.hidden');
}
async function isolate(window, surface) {
  const partition = window.webContents.session;
  assert.notEqual(partition, session.defaultSession);
  assert.equal(partition.isPersistent(), false);
  assert.equal(partition.storagePath, null);
  assert.equal(seenSessions.has(partition), false);
  seenSessions.add(partition); privateSessions++;
  assert.ok(observedWrappers.length < 20);
  observedWrappers.push({ prompt: surface === 'privateUnlock', session: new WeakRef(partition),
    window: new WeakRef(window), contents: new WeakRef(window.webContents), menu: new WeakRef(Menu.getApplicationMenu()) });
  const preferences = window.webContents.getLastWebPreferences();
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.sandbox, true);
  assert.deepEqual(await evaluate(window, `({ bridge: typeof globalThis.${surface}, ordinary: typeof globalThis.theatrum,
    node: typeof require, process: typeof process })`),
  { bridge: 'object', ordinary: 'undefined', node: 'undefined', process: 'undefined' });
  assert.equal(await partition.getCacheSize(), 0);
  return partition;
}

// Restrict native picker/OS-history adapters to the parent's synthetic files.
// Private/ordinary module exports, IPC handlers and access policies are untouched.
app.addRecentDocument = file => { assert.equal(file, cataloguePath); recentDocuments++; };
app.clearRecentDocuments = () => { throw new Error('Unexpected OS history mutation.'); };
app.requestSingleInstanceLock = () => true;
app.releaseSingleInstanceLock = () => undefined;
app.on('will-quit', event => {
  if (allowFinalQuit && finalChecksComplete) { return; }
  event.preventDefault();
  if (allowFinalQuit) { resolveFinalQuit(); }
  else {
    const error = new Error('Unexpected host quit.');
    error.diagnostic = { ...lifecycle, observedPrivateSessions: privateSessions, hostStateAvailable: false };
    try {
      Object.assign(error.diagnostic, { normalDestroyed: !!normalWindow?.isDestroyed(),
        windowCount: BrowserWindow.getAllWindows().length, normalAccepting: normalOperationScope.accepting,
        transitionActive: GLOBALS.catalogueTransitionActive, hostStateAvailable: true });
    } catch { /* A quit during main-module loading must not hide the original failure. */ }
    void fail(error);
  }
});
dialog.showOpenDialog = async (owner, options) => {
  assert.equal(options.title, 'Open private hub');
  assert.equal(owner, normalWindow);
  assert.deepEqual(options.properties, ['openDirectory', 'dontAddToRecent']);
  assert.equal(fs.realpathSync(encryptedDirectory), encryptedDirectory);
  return { canceled: false, filePaths: [encryptedDirectory] };
};
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  assert.equal(options.title, 'Allow Catalogue Folder Access?');
  assert.ok(options.detail.includes(sourceDirectory));
  return { response: 0, checkboxChecked: false };
};

// This is the real packaged ordinary startup, renderer and private coordinator.
// The parent prepared all large fixture data in a separate process.
// A reused profile restores its ordinary catalogue. Do not also request the
// same file on argv: that tests duplicate ordinary startup, not private restart.
const savedSettingsFile = path.join(settingsDirectory, 'settings.json');
if (fs.existsSync(savedSettingsFile)) {
  assert.equal(JSON.parse(fs.readFileSync(savedSettingsFile, 'utf8')).appState.currentVhaFile, cataloguePath);
  process.argv = [process.execPath];
} else { process.argv = [process.execPath, cataloguePath]; }
require(path.join(archive, 'main.js'));
const { normalOperationScope } = require(path.join(archive, 'node', 'normal-operation-scope.js'));
const { GLOBALS } = require(path.join(archive, 'node', 'main-globals.js'));

function ordinaryPaused() {
  assert.equal(normalWindow.isDestroyed(), false);
  assert.equal(normalWindow.isVisible(), false);
  assert.equal(normalOperationScope.accepting, false);
  assert.equal(GLOBALS.catalogueTransitionActive, true);
  const menu = Menu.getApplicationMenu();
  assert.notEqual(menu, ordinaryMenu);
  assert.ok(menu.getMenuItemById('private-native-close'));
  assert.equal(menu.getMenuItemById('private-hub-open'), null);
}
function ordinaryActive() {
  const windows = BrowserWindow.getAllWindows();
  assert.equal(windows.length, 1);
  assert.equal(windows[0], normalWindow);
  assert.equal(normalWindow.isDestroyed(), false);
  assert.equal(normalWindow.isVisible(), true);
  assert.equal(normalOperationScope.accepting, true);
  assert.equal(GLOBALS.catalogueTransitionActive, false);
  assert.equal(Menu.getApplicationMenu(), ordinaryMenu);
  assert.equal(recentDocuments, 1);
}
async function restored() {
  await until(() => BrowserWindow.getAllWindows().length === 1 && normalWindow.isVisible()
    && Menu.getApplicationMenu() === ordinaryMenu && normalOperationScope.accepting
    && GLOBALS.catalogueTransitionActive === false);
  await waitDom(normalWindow, 'document.body.inert === false');
  ordinaryActive();
}
async function openNative() {
  await until(() => Menu.getApplicationMenu()?.getMenuItemById('private-hub-open')?.enabled === true);
  assert.equal(Menu.getApplicationMenu(), ordinaryMenu);
  const item = ordinaryMenu.getMenuItemById('private-hub-open');
  assert.equal(typeof item.click, 'function');
  item.click(item, normalWindow, {});
}
async function pageReady(window, page) {
  await waitDom(window, `(() => {
    if (document.hidden) return false;
    const grid = document.getElementById('gallery-grid');
    const viewport = document.getElementById('gallery-content').getBoundingClientRect();
    const cards = [...grid.querySelectorAll('.video-card')];
    const visible = cards.filter(card => { const box = card.getBoundingClientRect();
      return box.bottom > viewport.top && box.top < viewport.bottom; });
    return document.getElementById('page-label').textContent === 'Page ${page} of ${Math.ceil(configuration.count / 48)}'
      && grid.getAttribute('aria-busy') === 'false' && cards.length === 48 && visible.length > 0
      && cards.every((card, index) => card.querySelector('.video-title')?.textContent
        === 'Synthetic archive ' + String((${page} - 1) * 48 + index).padStart(6, '0'))
      && visible.every(card => { const image = card.querySelector('img');
        return image && !image.hidden && image.complete && image.naturalWidth === 256; });
  })()`);
  await evaluate(window, `(async () => {
    const viewport = document.getElementById('gallery-content').getBoundingClientRect();
    const images = [...document.querySelectorAll('#gallery-grid .video-card')].filter(card => {
      const box = card.getBoundingClientRect(); return box.bottom > viewport.top && box.top < viewport.bottom;
    }).map(card => card.querySelector('img'));
    await Promise.all(images.map(image => image.decode()));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return true;
  })()`);
}

async function runCycle(index) {
  const prefix = index === 0 ? 'first' : 'reopen';
  probe.setPhase(prefix + 'Unlock');
  setStage('private-password');
  const openedAt = performance.now();
  await openNative();
  let prompt = await privateWindow('privateUnlock');
  let promptPartition = await isolate(prompt, 'privateUnlock');
  const promptContentsId = prompt.webContents.id;
  const promptPid = prompt.webContents.getOSProcessId();
  assert.notEqual(promptPid, normalWindow.webContents.getOSProcessId());
  retiredRendererPids.add(promptPid);
  observeOwnedProcesses();
  await keepVisible(prompt);
  await waitDom(prompt, '!document.getElementById("unlock").disabled');
  assert.equal(await evaluate(prompt, 'document.getElementById("password").value'), '');
  await evaluate(prompt, 'document.getElementById("password").focus(); true');
  await prompt.webContents.insertText(configuration.password);
  void evaluate(prompt, 'document.getElementById("unlock-form").requestSubmit(); true').catch(() => undefined);
  setStage('private-gallery');
  let gallery = await privateWindow('privateGallery');
  let partition = await isolate(gallery, 'privateGallery');
  const galleryContentsId = gallery.webContents.id;
  const galleryPid = gallery.webContents.getOSProcessId();
  assert.notEqual(galleryPid, normalWindow.webContents.getOSProcessId());
  retiredRendererPids.add(galleryPid);
  observeOwnedProcesses();
  assert.equal(prompt.isDestroyed(), true);
  assert.equal(webContents.fromId(promptContentsId), undefined);
  assert.equal(await promptPartition.getCacheSize(), 0);
  prompt = undefined; promptPartition = undefined;
  ordinaryPaused();
  await waitDom(normalWindow, 'document.body.inert === true');
  gallery.setSize(1280, 850);
  await keepVisible(gallery);
  probe.setPhase(prefix + 'Gallery');
  await pageReady(gallery, 1);
  const galleryReadyMs = performance.now() - openedAt;
  let saveMs = 0;
  if (configuration.exercise === 'full-save') {
    setStage('private-save');
    const previousSaves = configuration.cycleOffset + index;
    const previousNotes = configuration.marker + (previousSaves ? ' saved ' + previousSaves : '');
    const nextNotes = configuration.marker + ' saved ' + (previousSaves + 1);
    await evaluate(gallery, 'document.querySelector("#gallery-grid .video-card").click(); true');
    await waitDom(gallery, `document.getElementById('details-title').textContent === 'Synthetic archive 000000'
      && document.getElementById('details-notes').value === ${JSON.stringify(previousNotes)}`);
    await evaluate(gallery, 'document.getElementById("details-notes").focus(); document.getElementById("details-notes").select(); true');
    await gallery.webContents.insertText(nextNotes);
    await waitDom(gallery, '!document.getElementById("save-details").disabled');
    const saveStarted = performance.now();
    await evaluate(gallery, 'document.getElementById("save-details").click(); true');
    await waitDom(gallery, 'document.getElementById("edit-status").textContent === "Changes saved."');
    saveMs = performance.now() - saveStarted;
    await pageReady(gallery, 1);
  }
  await evaluate(gallery, 'document.getElementById("next-page").click(); true');
  await pageReady(gallery, 2);
  // Read-only observers and real-button clicks. Neither packaged bytes nor a
  // bridge, timer, retry, admission limit or production handler is replaced.
  await evaluate(gallery, pagingProbe);
  probe.setPhase(prefix + 'Paging');
  setStage('private-paging');
  const paging = await measureRapidPaging({ window: gallery, evaluate });
  probe.setPhase(prefix + 'Settled');
  await delay(2000);
  ordinaryPaused();
  const settledMemory = await probe.checkpoint(prefix + 'Settled');
  assert.equal(await partition.getCacheSize(), 0);

  setStage('private-lock');
  probe.setPhase(prefix + 'Lock');
  const lockStarted = performance.now();
  void evaluate(gallery, 'document.getElementById("lock-hub").click(); true').catch(() => undefined);
  await restored();
  const lockMs = performance.now() - lockStarted;
  assert.equal(gallery.isDestroyed(), true);
  assert.equal(webContents.fromId(galleryContentsId), undefined);
  assert.equal(await partition.getCacheSize(), 0);
  // Do not pin retired Electron sessions/windows across post-lock sampling.
  // Only bounded numeric results leave this frame; identities use a WeakSet.
  gallery = undefined; partition = undefined;
  return { index, galleryReadyMs, saveMs, lockMs, paging, settledMemory,
    savedEdits: configuration.exercise === 'full-save' ? 1 : 0,
    checks: { nativePasswordUnlock: true, ordinaryPaused: true, privateDestroyed: true,
      ordinaryRestored: true, menuRestored: true, freshPrivateSessions: true, privateCacheEmpty: true,
      nonpersistentPrivateSessions: true, noPrivateRecentWrites: true } };
}

async function cancelPrompt() {
  await openNative();
  let prompt = await privateWindow('privateUnlock');
  let partition = await isolate(prompt, 'privateUnlock');
  const contentsId = prompt.webContents.id;
  const pid = prompt.webContents.getOSProcessId();
  assert.notEqual(pid, normalWindow.webContents.getOSProcessId());
  retiredRendererPids.add(pid);
  ordinaryPaused();
  await waitDom(normalWindow, 'document.body.inert === true');
  await keepVisible(prompt);
  await waitDom(prompt, '!document.getElementById("cancel").disabled');
  assert.equal(await evaluate(prompt, 'document.getElementById("password").value'), '');
  const started = performance.now();
  void evaluate(prompt, 'document.getElementById("cancel").click(); true').catch(() => undefined);
  await restored();
  const cancelMs = performance.now() - started;
  assert.equal(prompt.isDestroyed(), true);
  assert.equal(webContents.fromId(contentsId), undefined);
  assert.equal(await partition.getCacheSize(), 0);
  prompt = undefined; partition = undefined;
  return cancelMs;
}

async function runCancelCycle(index) {
  probe.setPhase((index === 0 ? 'first' : 'reopen') + 'Unlock');
  setStage('private-password-cancel');
  // Match the full cycle's two fresh sessions, without unlocking a catalogue.
  const firstCancelMs = await cancelPrompt();
  const secondCancelMs = await cancelPrompt();
  return { index, firstCancelMs, secondCancelMs,
    checks: { actualCancelButton: true, twoFreshPrompts: true, privateDestroyed: true,
      ordinaryRestored: true, privateCacheEmpty: true, noPrivateRecentWrites: true } };
}

async function observeLockedIdle(index) {
  const prefix = index === 0 ? 'first' : 'reopen';
  setStage('locked-idle');
  probe.setPhase(prefix + 'Locked');
  const started = performance.now();
  const samples = [];
  const seconds = [0, 2, 5, 10, 20, 30].filter(value => value <= configuration.idleSeconds);
  for (const targetSeconds of seconds) {
    await delay(Math.max(0, targetSeconds * 1000 - (performance.now() - started)));
    ordinaryActive();
    await waitDom(normalWindow, 'document.body.inert === false');
    observeOwnedProcesses();
    const memory = await probe.checkpoint(prefix + 'Locked');
    const retiredRendererProcesses = app.getAppMetrics().filter(metric => retiredRendererPids.has(metric.pid)).length;
    if (targetSeconds >= 5) { assert.equal(retiredRendererProcesses, 0); }
    samples.push({ targetSeconds, elapsedMs: performance.now() - started, retiredRendererProcesses, memory });
  }
  return samples;
}

function validateMetrics(value) {
  if (Array.isArray(value)) { assert.ok(value.length <= 100); value.forEach(validateMetrics); }
  else if (value && typeof value === 'object') {
    assert.ok(Object.keys(value).length <= 40);
    for (const [key, child] of Object.entries(value)) {
      assert.match(key, /^[a-zA-Z][a-zA-Z0-9]{0,50}$/); validateMetrics(child);
    }
  } else if (typeof value !== 'boolean') { assert.ok(Number.isFinite(value) && value >= 0); }
}

async function run() {
  await configured;
  assert.equal(typeof configuration.password, 'string');
  assert.equal(typeof configuration.marker, 'string');
  assert.ok(Number.isInteger(configuration.cycles) && configuration.cycles >= 1 && configuration.cycles <= 10);
  assert.ok([5, 10, 20, 30].includes(configuration.idleSeconds));
  assert.ok([1000, 10000, 100000].includes(configuration.count));
  assert.ok(['full', 'full-save', 'cancel'].includes(configuration.exercise));
  assert.ok(Number.isSafeInteger(configuration.cycleOffset) && configuration.cycleOffset >= 0
    && configuration.cycleOffset + configuration.cycles <= 10);
  setStage('ordinary-startup');
  await app.whenReady();
  powerMonitor.on('suspend', () => { lifecycle.suspend++; });
  powerMonitor.on('lock-screen', () => { lifecycle.lockScreen++; });
  powerMonitor.on('shutdown', () => { lifecycle.shutdown++; });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }));
  await until(() => {
    normalWindow = BrowserWindow.getAllWindows().find(window => !window.isDestroyed());
    return !!normalWindow;
  });
  normalWindow.setSize(1280, 850);
  normalWindow.on('closed', () => { lifecycle.normalClosed++; });
  normalWindow.webContents.on('render-process-gone', (_event, details) => {
    lifecycle.normalRendererGone++;
    lifecycle.normalRendererReason = ['clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure']
      .indexOf(details.reason) + 1;
  });
  await keepVisible(normalWindow);
  await waitDom(normalWindow, 'typeof globalThis.theatrum === "object" && document.querySelector(".workbench-catalogue strong")?.textContent === "Synthetic" && document.querySelector("app-thumbnail img.full-filmstrip")?.naturalWidth === 64');
  ordinaryMenu = Menu.getApplicationMenu();
  assert.ok(ordinaryMenu.getMenuItemById('private-hub-open'));
  await restored();
  probe = createPerformanceProbe(app);
  setStage('ordinary-baseline');
  const baselineReady = await probe.checkpoint('baseline');
  await delay(20_000);
  ordinaryActive();
  const baseline = await probe.checkpoint('baseline');
  const baselineListeners = listenerCounts();
  observeOwnedProcesses();
  const cycles = [];
  for (let index = 0; index < configuration.cycles; index++) {
    const result = configuration.exercise === 'cancel' ? await runCancelCycle(index) : await runCycle(index);
    result.lockedIdle = await observeLockedIdle(index);
    // Collect memory before dereferencing; WeakRef keeps a target alive for this
    // JS job. Counters do not enumerate invoke handlers or prove GC/erasure.
    result.retention = { listeners: listenerCounts(), wrappers: retiredWrapperCounts() };
    assert.deepEqual(result.retention.listeners, baselineListeners);
    validateMetrics(result);
    cycles.push(result);
    await send({ type: 'cycle', index, metrics: result });
  }
  assert.equal(privateSessions, configuration.cycles * 2);
  const memory = probe.finish();
  assert.equal(memory.passed, true);
  assert.equal(memory.errors, 0);
  const metrics = { count: configuration.count, cycles, baselineReady, baseline, baselineListeners, baselineIdleSeconds: 20,
    privateSessions, memory, lifecycle: { ...lifecycle }, checks: { packagedMain: true, ordinaryRendererLoaded: true,
      packagedAssetsUnmodified: true, noForcedGc: true, keptVisible: true } };
  validateMetrics(metrics);
  observeOwnedProcesses();
  configuration.password = undefined; configuration.marker = undefined;
  setStage('ordinary-close');
  allowFinalQuit = true;
  normalWindow.close();
  await finalQuit;
  assert.equal(normalWindow.isDestroyed(), true);
  const settings = JSON.parse(fs.readFileSync(path.join(settingsDirectory, 'settings.json'), 'utf8'));
  assert.equal(settings.appState.currentVhaFile, cataloguePath);
  assert.equal(recentDocuments, 1);
  await send({ type: 'owned-processes', processes: [...observedProcesses].map(([pid, creationTime]) => ({ pid, creationTime })) });
  await send({ type: 'complete', metrics });
  finalChecksComplete = true;
  app.quit();
}
void run().catch(fail);
