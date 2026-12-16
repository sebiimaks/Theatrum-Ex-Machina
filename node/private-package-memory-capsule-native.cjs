/* Synthetic protected-prompt, session-infrastructure and availability memory controls. Never shipped. */
'use strict';
const assert = require('node:assert/strict');
const fixturePaths = require('../bin/native-fixture-paths.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, protocol, session, webContents } = require('electron');
const { createPerformanceProbe } = require('./private-performance-probe.cjs');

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
const encryptedDirectory = path.join(fixture, 'encrypted-hub');
assert.equal(fs.realpathSync(encryptedDirectory), encryptedDirectory);
let configuration;
let resolveConfiguration;
const configured = new Promise(resolve => { resolveConfiguration = resolve; });
let probe;
let stage = 'configuration';
let allowFinalQuit = false;
let privateSessions = 0;
const seenSessions = new WeakSet();
const observedWrappers = [];
const infrastructureSessions = [];
const sessionCleanup = { started: 0, settled: 0, operations: 0 };
const retiredRendererPids = new Set();
// Keep numeric identities only, never process/window/session objects.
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

const lifecycle = { beforeQuit: 0, suspend: 0, lockScreen: 0, shutdown: 0 };
app.on('before-quit', () => { lifecycle.beforeQuit++; });
app.on('window-all-closed', () => undefined);
app.on('will-quit', event => {
  if (!allowFinalQuit) { event.preventDefault(); void fail(new Error('Unexpected capsule quit')); }
});
app.addRecentDocument = () => { throw new Error('Unexpected OS history write.'); };
app.clearRecentDocuments = () => { throw new Error('Unexpected OS history mutation.'); };
dialog.showOpenDialog = async () => { throw new Error('Unexpected native picker.'); };
dialog.showMessageBox = async () => { throw new Error('Unexpected native dialog.'); };
protocol.registerSchemesAsPrivileged([{ scheme: 'theatrum', privileges: {
  standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true,
} }]);
const { PrivateHubBrowser } = require(path.join(archive, 'node/private-hub-browser.js'));
const { PrivateHubStore } = require(path.join(archive, 'node/private-hub-store.js'));
const { createPrivateTouchIdProvider } = require(path.join(archive, 'node/private-touch-id.js'));
const { PrivateHubLease } = require(path.join(archive, 'node/private-hub-lock.js'));
const { createPrivateUnlockProtocolHandler } = require(path.join(archive, 'node/private-browser-protocol.js'));
const nativeTouchId = createPrivateTouchIdProvider();
const nativeAvailability = { started: 0, settled: 0, available: 0, unavailable: 0 };
// Observe the real provider without replacing its checks, native implementation or result.
const touchId = { ...nativeTouchId, availability: async () => {
  nativeAvailability.started++;
  try {
    const result = await nativeTouchId.availability();
    assert.ok(['available', 'unavailable'].includes(result));
    nativeAvailability[result]++;
    return result;
  } finally { nativeAvailability.settled++; }
} };
let baselineMenu;
const availability = { started: 0, settled: 0 };
const creationCounts = { windows: 0, contents: 0, sessions: 0 };
app.on('browser-window-created', () => { creationCounts.windows++; });
app.on('web-contents-created', () => { creationCounts.contents++; });
app.on('session-created', () => { creationCounts.sessions++; });
function listenerCounts() {
  const total = emitter => emitter.eventNames().reduce((sum, name) => sum + emitter.listenerCount(name), 0);
  return { appTotal: total(app), appBeforeQuit: app.listenerCount('before-quit'),
    powerTotal: total(powerMonitor), powerSuspend: powerMonitor.listenerCount('suspend'),
    powerLockScreen: powerMonitor.listenerCount('lock-screen'), powerShutdown: powerMonitor.listenerCount('shutdown'),
    ipcEventTotal: total(ipcMain), ipcPasswordCancel: ipcMain.listenerCount('private-password-cancel') };
}
function retiredWrapperCounts() {
  const result = { observed: observedWrappers.length, infrastructureSessions: 0, promptSessions: 0, gallerySessions: 0,
    windows: 0, contents: 0, menus: 0, promptWindows: 0, galleryWindows: 0,
    promptContents: 0, galleryContents: 0, promptMenus: 0, galleryMenus: 0 };
  for (const item of infrastructureSessions) {
    if (item.deref() !== undefined) { result.infrastructureSessions++; }
  }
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
  const line = [...(error?.stack ?? '').matchAll(/private-package-memory-capsule-native\.cjs:(\d+):/g)][0]?.[1];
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
      if (window.isDestroyed()) { continue; }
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

async function checkAvailability(signal) {
  if (signal.aborted) { return false; }
  availability.started++;
  try {
    // Successful settlement includes the production finally/lock barrier, which
    // confirms helper closure and descriptor close before returning.
    const available = await PrivateHubStore.touchIdAvailable(encryptedDirectory, touchId, signal);
    return !signal.aborted && available === true;
  } finally { availability.settled++; }
}
function requestPrompt() {
  const controller = new AbortController();
  const pending = PrivateHubBrowser.requestPassword({ signal: controller.signal, lifecycle: 'standalone',
    isCurrent: () => !controller.signal.aborted,
    touchIdAvailable: () => checkAvailability(controller.signal) });
  return { pending, abort: () => controller.abort() };
}
async function queryWithoutWindow() {
  inactive();
  const controller = new AbortController();
  const started = performance.now();
  try { assert.equal(await checkAvailability(controller.signal), false); }
  finally { controller.abort(); }
  inactive();
  return performance.now() - started;
}
async function runAvailabilityCycle(index) {
  probe.setPhase((index === 0 ? 'first' : 'reopen') + 'Unlock');
  setStage('availability-queries');
  const firstQueryMs = await queryWithoutWindow();
  const secondQueryMs = await queryWithoutWindow();
  return { index, firstQueryMs, secondQueryMs, checks: {
    twoCompletedQueries: true, noWindowsCreated: true, noOrdinaryRenderer: true,
    realAvailabilityProvider: true, cleanupBarrierAwaited: true, noPrivateRecentWrites: true,
  } };
}
// These diagnostic callbacks have no window, catalogue or browser-owner scope.
// They deliberately deny everything; they are not replacements for production callbacks.
function configureInfrastructureDenials(isolated) {
  isolated.setPreloads([]);
  isolated.setSpellCheckerEnabled(false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.setDisplayMediaRequestHandler((_request, callback) => callback({}), { useSystemPicker: false });
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((_details, callback) => callback({ cancel: true }));
  isolated.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const name of Object.keys(headers)) {
      if (['cookie', 'authorization', 'proxy-authorization', 'referer'].includes(name.toLowerCase())) { delete headers[name]; }
    }
    callback({ requestHeaders: headers, cancel: true });
  });
}
function infrastructureLifetime() {
  // Construct separately so the registered protocol captures only this token.
  let current = true;
  return { isCurrent: () => current, revoke: () => { current = false; } };
}
async function sessionWithoutWindow() {
  inactive();
  const started = performance.now();
  let isolated;
  const lifetime = infrastructureLifetime();
  try {
    const candidate = session.fromPartition('private-hub-memory-' + randomBytes(24).toString('hex'), { cache: false });
    assert.notEqual(candidate, session.defaultSession);
    assert.equal(candidate.isPersistent(), false);
    assert.equal(candidate.storagePath, null);
    assert.equal(seenSessions.has(candidate), false);
    isolated = candidate;
    seenSessions.add(isolated); privateSessions++;
    assert.ok(infrastructureSessions.length < 20);
    infrastructureSessions.push(new WeakRef(isolated));
    configureInfrastructureDenials(isolated);
    isolated.enableNetworkEmulation({ offline: true });
    await isolated.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:0', proxyBypassRules: '<-loopback>' });
    const routes = await Promise.all(['http://127.0.0.1/', 'https://theatrum.invalid/', 'ws://[::1]/', 'wss://theatrum.invalid/']
      .map(url => isolated.resolveProxy(url)));
    assert.ok(routes.every(route => route === 'PROXY 127.0.0.1:0'));
    const handler = createPrivateUnlockProtocolHandler({ appDirectory: path.join(archive, 'private-unlock'),
      isCurrent: lifetime.isCurrent });
    const entry = await handler(new Request('theatrum://app/index.html', { method: 'HEAD' }));
    assert.equal(entry.status, 200);
    assert.equal(entry.headers.get('content-type'), 'text/html; charset=utf-8');
    await isolated.protocol.handle('theatrum', handler);
    assert.equal(await isolated.getCacheSize(), 0);
    await queryWithoutWindow();
    lifetime.revoke();
    const revoked = await handler(new Request('theatrum://app/index.html', { method: 'HEAD' }));
    assert.equal(revoked.status, 404);
  } finally {
    lifetime.revoke();
    if (isolated) {
      // All attempts start independently, just like production retirement.
      // Permanent denial/protocol handlers remain installed; never reuse the session.
      sessionCleanup.started++;
      const cleanup = [() => isolated.closeAllConnections(), () => isolated.clearData(),
        () => isolated.clearCache(), () => isolated.clearCodeCaches({}),
        () => isolated.clearAuthCache(), () => isolated.clearHostResolverCache()];
      const results = await Promise.allSettled(cleanup.map(operation => Promise.resolve().then(operation)));
      sessionCleanup.operations += results.length; sessionCleanup.settled++;
      assert.ok(results.every(result => result.status === 'fulfilled'));
      assert.equal(await isolated.getCacheSize(), 0);
      assert.equal(await isolated.protocol.isProtocolHandled('theatrum'), true);
      assert.equal(isolated.listenerCount('will-download'), 1);
      isolated = undefined;
    }
  }
  inactive();
  return performance.now() - started;
}
async function runSessionCycle(index) {
  probe.setPhase((index === 0 ? 'first' : 'reopen') + 'Unlock');
  setStage('session-infrastructure');
  const firstSessionMs = await sessionWithoutWindow();
  const secondSessionMs = await sessionWithoutWindow();
  return { index, firstSessionMs, secondSessionMs, checks: {
    twoFreshSessions: true, noWindowsCreated: true, noOrdinaryRenderer: true,
    permanentDenialsKept: true, proxyVerified: true, protocolRevoked: true,
    allSixCleanupOperations: true, privateCacheEmpty: true, cleanupBarrierAwaited: true,
  } };
}
function inactive() {
  assert.equal(BrowserWindow.getAllWindows().length, 0);
  assert.equal(webContents.getAllWebContents().length, 0);
  assert.equal(Menu.getApplicationMenu(), baselineMenu);
}
async function cancelPrompt() {
  inactive();
  const expectedQueryCount = availability.started + 1;
  const request = requestPrompt();
  let prompt; let partition;
  // Fail promptly on initialization failure without leaving a rejected promise unobserved.
  const failed = request.pending.then(() => { throw new Error('Prompt closed before discovery.'); });
  try {
    prompt = await Promise.race([privateWindow('privateUnlock'), failed]);
    partition = await isolate(prompt, 'privateUnlock');
    const contentsId = prompt.webContents.id;
    retiredRendererPids.add(prompt.webContents.getOSProcessId());
    observeOwnedProcesses();
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    assert.ok(Menu.getApplicationMenu()?.getMenuItemById('private-native-close'));
    await keepVisible(prompt);
    await waitDom(prompt, '!document.getElementById("cancel").disabled');
    // Match the no-window workload: complete the genuine query before the
    // actual Cancel click. Production cancellation/cleanup remains unchanged.
    await until(() => availability.settled === expectedQueryCount);
    assert.equal(nativeAvailability.settled, expectedQueryCount);
    assert.equal(await evaluate(prompt, 'document.getElementById("password").value'), '');
    const started = performance.now();
    void evaluate(prompt, 'document.getElementById("cancel").click(); true').catch(() => undefined);
    assert.equal(await request.pending, undefined);
    const cancelMs = performance.now() - started;
    assert.equal(prompt.isDestroyed(), true);
    assert.equal(webContents.fromId(contentsId), undefined);
    assert.equal(await partition.getCacheSize(), 0);
    inactive();
    return cancelMs;
  } finally {
    request.abort();
    await request.pending;
    prompt = undefined; partition = undefined;
  }
}
async function runCancelCycle(index) {
  probe.setPhase((index === 0 ? 'first' : 'reopen') + 'Unlock');
  setStage('capsule-password-cancel');
  const firstCancelMs = await cancelPrompt();
  const secondCancelMs = await cancelPrompt();
  return { index, firstCancelMs, secondCancelMs,
    checks: { actualCancelButton: true, twoFreshPrompts: true, privateDestroyed: true,
      standaloneLifecycle: true, noOrdinaryRenderer: true, menuRestored: true,
      privateCacheEmpty: true, noPrivateRecentWrites: true, cleanupBarrierAwaited: true } };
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
    inactive();
    const memory = await probe.checkpoint(prefix + 'Locked');
    observeOwnedProcesses();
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
  assert.ok(['capsule', 'availability', 'sessions'].includes(configuration.exercise));
  assert.ok(Number.isInteger(configuration.cycles) && configuration.cycles >= 1 && configuration.cycles <= 10);
  assert.equal(configuration.idleSeconds, 30);
  // Empty-password cancellation never needs the synthetic unlock password/marker.
  configuration.password = undefined; configuration.marker = undefined;
  await app.whenReady();
  powerMonitor.on('suspend', () => { lifecycle.suspend++; });
  powerMonitor.on('lock-screen', () => { lifecycle.lockScreen++; });
  powerMonitor.on('shutdown', () => { lifecycle.shutdown++; });
  baselineMenu = Menu.getApplicationMenu();
  inactive();
  probe = createPerformanceProbe(app);
  setStage('standalone-baseline');
  const baselineReady = await probe.checkpoint('baseline');
  observeOwnedProcesses();
  await delay(20_000);
  inactive();
  const baseline = await probe.checkpoint('baseline');
  observeOwnedProcesses();
  const baselineListeners = listenerCounts();
  const baselineCreations = { ...creationCounts };
  const cycles = [];
  for (let index = 0; index < configuration.cycles; index++) {
    const result = configuration.exercise === 'availability'
      ? await runAvailabilityCycle(index) : configuration.exercise === 'sessions'
        ? await runSessionCycle(index) : await runCancelCycle(index);
    result.lockedIdle = await observeLockedIdle(index);
    result.retention = { listeners: listenerCounts(), wrappers: retiredWrapperCounts() };
    assert.deepEqual(result.retention.listeners, baselineListeners);
    assert.equal(availability.started, availability.settled);
    assert.equal(availability.started, (index + 1) * 2);
    assert.equal(nativeAvailability.started, availability.started);
    assert.equal(nativeAvailability.settled, availability.settled);
    if (configuration.exercise === 'availability') {
      assert.deepEqual(creationCounts, baselineCreations);
      assert.equal(privateSessions, 0);
    }
    if (configuration.exercise === 'sessions') {
      assert.equal(creationCounts.windows, baselineCreations.windows);
      assert.equal(creationCounts.contents, baselineCreations.contents);
      assert.equal(creationCounts.sessions - baselineCreations.sessions, privateSessions + 1);
      assert.equal(privateSessions, (index + 1) * 2);
      assert.deepEqual(sessionCleanup, { started: privateSessions, settled: privateSessions, operations: privateSessions * 6 });
    }
    result.sessionCleanup = { ...sessionCleanup };
    result.availability = { ...availability };
    result.nativeAvailability = { ...nativeAvailability };
    result.creations = { ...creationCounts };
    validateMetrics(result); cycles.push(result);
    await send({ type: 'cycle', index, metrics: result });
  }
  assert.equal(privateSessions, configuration.exercise === 'availability' ? 0 : configuration.cycles * 2);
  const memory = probe.finish();
  assert.equal(memory.passed, true); assert.equal(memory.errors, 0);
  // Outside the measured interval, independently confirm the OS lease is
  // reacquirable; the persistent empty lock inode is never removed.
  const finalLease = await PrivateHubLease.acquire(encryptedDirectory);
  await finalLease.release();
  const metrics = { count: configuration.count, cycles, baselineReady, baseline, baselineListeners,
    baselineIdleSeconds: 20, privateSessions, baselineCreations, memory, lifecycle: { ...lifecycle },
    checks: { packagedPrivateBrowser: configuration.exercise === 'capsule',
      packagedUnlockProtocol: configuration.exercise !== 'availability',
      noOrdinaryRenderer: true, packagedAssetsUnmodified: true,
      noForcedGc: true, keptVisible: configuration.exercise === 'capsule',
      windowFreeControl: configuration.exercise !== 'capsule',
      sessionInfrastructureControl: configuration.exercise === 'sessions',
      realAvailabilityProviderUsed: true, queriesCompletedBeforeRetirement: true,
      finalLeaseReacquiredAndReleased: true } };
  validateMetrics(metrics);
  inactive();
  observeOwnedProcesses();
  await send({ type: 'owned-processes', processes: [...observedProcesses].map(([pid, creationTime]) => ({ pid, creationTime })) });
  await send({ type: 'complete', metrics });
  allowFinalQuit = true;
  // All protected cleanup and lease release completed before normal app shutdown.
  app.quit();
}
void run().catch(fail);
