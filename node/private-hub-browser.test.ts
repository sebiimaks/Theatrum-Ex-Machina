import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import * as fs from 'node:fs/promises';
import { NewImageElement } from '../interfaces/final-object.interface';
import { test, type TestContext } from 'node:test';
import type { PrivateHubSession } from './private-hub-session';
import type { PrivateHubBrowser as PrivateHubBrowserInstance, PrivateHubLifecycle } from './private-hub-browser';
import { PrivateSourcePlayback } from './private-source-playback';
import * as conversionDestination from './private-conversion-destination';

const app = Object.assign(new EventEmitter(), { isReady: () => true, quits: 0, quit() { this.quits++; } });
const powerMonitor = new EventEmitter();
const dialog = { showOpenDialog: async (_window: unknown, _options: unknown) => ({ canceled: true, filePaths: [] as string[] }),
  showMessageBox: async (_window: unknown, _options: unknown) => ({ response: 1 }),
  showSaveDialog: async (_window: unknown, _options: unknown) => ({ canceled: true, filePath: undefined as string | undefined }) };
const invokeHandlers = new Map<string, (...args: any[]) => unknown>();
const ipcMain = Object.assign(new EventEmitter(), {
  handle: (channel: string, handler: (...args: any[]) => unknown) => {
    assert.equal(invokeHandlers.has(channel), false); invokeHandlers.set(channel, handler);
  },
  removeHandler: (channel: string) => { invokeHandlers.delete(channel); },
});
let load: () => Promise<void> = async () => undefined;
let createError = false;
let persistent = false;
let cleanupError = false;
let proxyRoute = 'PROXY 127.0.0.1:0';
const sessions: MockSession[] = [];
const windows: MockWindow[] = [];
const partitions: string[] = [];

class MockSession extends EventEmitter {
  storagePath: string | null = null;
  cleanups: string[] = [];
  preloads: string[];
  spellcheck: boolean;
  offline: boolean;
  permissions: (...args: any[]) => void;
  permissionCheck: (...args: any[]) => boolean;
  devicePermission: () => boolean;
  display: (...args: any[]) => void;
  request: (...args: any[]) => void;
  headers: (...args: any[]) => void;
  handler: (request: Request) => Promise<Response>;
  protocol = { handle: (_scheme: string, handler: (request: Request) => Promise<Response>) => { this.handler = handler; } };
  webRequest = {
    onBeforeRequest: (handler: (...args: any[]) => void) => { this.request = handler; },
    onBeforeSendHeaders: (handler: (...args: any[]) => void) => { this.headers = handler; },
  };
  isPersistent(): boolean { return persistent; }
  setPreloads(value: string[]): void { this.preloads = value; }
  setSpellCheckerEnabled(value: boolean): void { this.spellcheck = value; }
  setPermissionRequestHandler(value: (...args: any[]) => void): void { this.permissions = value; }
  setPermissionCheckHandler(value: (...args: any[]) => boolean): void { this.permissionCheck = value; }
  setDevicePermissionHandler(value: () => boolean): void { this.devicePermission = value; }
  setDisplayMediaRequestHandler(value: (...args: any[]) => void): void { this.display = value; }
  enableNetworkEmulation(value: { offline: boolean }): void { this.offline = value.offline; }
  async setProxy(value: unknown): Promise<void> { assert.deepEqual(value, { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:0', proxyBypassRules: '<-loopback>' }); }
  async resolveProxy(): Promise<string> { return proxyRoute; }
  async clear(name: string): Promise<void> { this.cleanups.push(name); if (cleanupError && name === 'data') { throw new Error('secret diagnostics'); } }
  closeAllConnections(): Promise<void> { return this.clear('connections'); }
  clearData(): Promise<void> { return this.clear('data'); }
  clearCache(): Promise<void> { return this.clear('cache'); }
  clearCodeCaches(): Promise<void> { return this.clear('code'); }
  clearAuthCache(): Promise<void> { return this.clear('auth'); }
  clearHostResolverCache(): Promise<void> { return this.clear('dns'); }
}

class MockContents extends EventEmitter {
  id = windows.length + 1;
  popup: () => { action: string };
  rtc: string;
  destroyed = false;
  url = '';
  focused = true;
  ignoredMenuShortcuts = false;
  pastes = 0;
  selections = 0;
  isFocused(): boolean { return this.focused; }
  setIgnoreMenuShortcuts(value: boolean): void { this.ignoredMenuShortcuts = value; }
  paste(): void { this.pastes++; }
  selectAll(): void { this.selections++; }
  mainFrame = { url: '', parent: null, detached: false, isDestroyed: () => this.destroyed };
  isDestroyed(): boolean { return this.destroyed; }
  getURL(): string { return this.url; }
  setWindowOpenHandler(value: () => { action: string }): void { this.popup = value; }
  setWebRTCIPHandlingPolicy(value: string): void { this.rtc = value; }
}
class MockWindow extends EventEmitter {
  webContents = new MockContents();
  destroyed = false;
  hidden = false;
  shown = false;
  menu: unknown;
  constructor(readonly options: Record<string, any>) { super(); if (createError) { throw new Error('private constructor diagnostics'); } windows.push(this); }
  isDestroyed(): boolean { return this.destroyed; }
  hide(): void { this.hidden = true; }
  show(): void { this.shown = true; }
  destroy(): void { this.destroyed = true; this.webContents.destroyed = true; this.webContents.emit('destroyed'); this.emit('closed'); }
  setMenu(menu: unknown): void { this.menu = menu; }
  loadURL(url: string): Promise<void> {
    assert.equal(url, 'theatrum://app/index.html');
    this.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url });
    this.webContents.url = url; this.webContents.mainFrame.url = url;
    return load();
  }
}
const defaultSession = {};
const session = {
  defaultSession,
  fromPartition: (partition: string, options: { cache: boolean }) => {
    assert.deepEqual(options, { cache: false }); partitions.push(partition);
    const value = new MockSession(); sessions.push(value); return value;
  },
};

const NodeModule = require('node:module');
const originalLoad = NodeModule._load;
let PrivateHubBrowser: typeof import('./private-hub-browser').PrivateHubBrowser;
let nativeMenus: typeof import('./private-native-menu');
let galleryRequests: typeof import('./private-gallery-request');
let isPrivateBrowserDisposedFailure: typeof import('./private-hub-browser').isPrivateBrowserDisposedFailure;
try {
  NodeModule._load = function(request: string, ...args: unknown[]) {
    if (request === 'electron') { return { app, powerMonitor, BrowserWindow: MockWindow, session, ipcMain, dialog }; }
    return originalLoad.call(this, request, ...args);
  };
  nativeMenus = require('./private-native-menu');
  galleryRequests = require('./private-gallery-request');
  PrivateHubBrowser = require('./private-hub-browser').PrivateHubBrowser;
  isPrivateBrowserDisposedFailure = require('./private-hub-browser').isPrivateBrowserDisposedFailure;
} finally { NodeModule._load = originalLoad; }

function fixture(t: TestContext) {
  load = async () => undefined; createError = false; persistent = false; cleanupError = false;
  proxyRoute = 'PROXY 127.0.0.1:0';
  sessions.length = 0; windows.length = 0; app.quits = 0;
  const menu = { active: false, owned: true, releases: 0, quarantines: 0, releaseError: false,
    callbacks: undefined as import('./private-native-menu').PrivateNativeMenuOptions | undefined };
  t.mock.method(nativeMenus, 'acquirePrivateNativeMenu', (options: import('./private-native-menu').PrivateNativeMenuOptions) => {
    assert.equal(menu.active, false); menu.active = true; menu.callbacks = options;
    return { check: () => menu.owned,
      release: () => { if (menu.releaseError) { throw new Error('Synthetic menu restore failure'); }
        assert.equal(windows.length === 0 || windows.at(-1).destroyed, true); menu.active = false; menu.releases++; },
      quarantine: () => { menu.quarantines++; } };
  });
  const controller = new AbortController();
  let current = true;
  let lockCompletion: Promise<void> = Promise.resolve();
  let resolveRevocation!: () => void; let rejectRevocation!: (error: unknown) => void;
  const revocationDrain = new Promise<void>((resolve, reject) => { resolveRevocation = resolve; rejectRevocation = reject; });
  void revocationDrain.catch(() => undefined);
  let locks = 0;
  let catalogueReads = 0;
  const bridgeAtLock: string[][] = [];
  const hub = {
    isCurrent: (generation: number) => current && generation === 1,
    revocationSignal: (generation: number) => { assert.equal(generation, 1); return controller.signal; },
    revocationDrained: (generation: number) => { assert.equal(generation, 1); return revocationDrain; },
    readCatalogue: async (generation: number) => { assert.equal(generation, 1); catalogueReads++; return { images: [] }; },
    readProtection: async () => ({ autoLockMinutes: 5 }),
    updateProtection: async (_generation: number, value: unknown) => value,
    relocateSource: async () => ({ status: 'relocated' }),
    resetPlaybackHistory: async () => ({ status: 'unchanged' }),
    resumePasswordChange: async () => 'not-found',
    lock: () => {
      bridgeAtLock.push([...invokeHandlers.keys(), ...ipcMain.eventNames().map(String)]);
      locks++; current = false; controller.abort();
      void lockCompletion.then(resolveRevocation, rejectRevocation);
      return lockCompletion;
    },
  } as unknown as PrivateHubSession;
  let browser: PrivateHubBrowserInstance | undefined;
  const create = async (overrides: Partial<import('./private-hub-browser').PrivateHubBrowserOptions> = {}) => {
    browser = await PrivateHubBrowser.create({ hub, generation: 1, appDirectory: path.resolve(__dirname, '../src'), ...overrides }); return browser;
  };
  t.after(async () => {
    await browser?.close(); assert.equal(powerMonitor.listenerCount('suspend'), 0); assert.equal(app.listenerCount('before-quit'), 0);
    assert.equal(invokeHandlers.size, 0); assert.equal(ipcMain.listenerCount('private-password-cancel'), 0);
    assert.equal(ipcMain.listenerCount('private-gallery-lock'), 0);
    assert.equal(ipcMain.listenerCount('private-gallery-stop-original'), 0);
    assert.equal(ipcMain.listenerCount('private-gallery-cancel-source-connection'), 0);
    assert.equal(ipcMain.listenerCount('private-gallery-cancel-import'), 0);
  });
  return { hub, create, menu, bridgeAtLock, catalogueReads: () => catalogueReads, locks: () => locks,
    delayLock: (completion: Promise<void>) => { lockCompletion = completion; } };
}

test('creates only a fresh memory session with restrictive window preferences and no ordinary preload', async t => {
  const { create } = fixture(t);
  const browser = await create();
  const isolated = sessions[0];
  const window = windows[0];
  assert.match(partitions.at(-1)!, /^private-hub-[0-9a-f]{48}$/);
  assert.equal(isolated.storagePath, null);
  assert.deepEqual(isolated.preloads, []);
  assert.equal(isolated.spellcheck, false);
  assert.equal(isolated.offline, true);
  const preferences = window.options.webPreferences;
  assert.equal(preferences.session, isolated);
  assert.equal(preferences.preload, path.resolve(__dirname, '../private-gallery-preload.cjs'));
  for (const key of ['nodeIntegration', 'nodeIntegrationInSubFrames', 'nodeIntegrationInWorker', 'allowRunningInsecureContent',
    'webviewTag', 'spellcheck', 'devTools', 'enableWebSQL', 'navigateOnDragDrop']) { assert.equal(preferences[key], false, key); }
  for (const key of ['sandbox', 'contextIsolation', 'webSecurity', 'disableDialogs']) { assert.equal(preferences[key], true, key); }
  assert.equal(preferences.v8CacheOptions, 'none');
  assert.equal(window.options.show, false);
  assert.equal(window.menu, null);
  assert.equal(window.webContents.ignoredMenuShortcuts, true);
  assert.equal(window.webContents.rtc, 'disable_non_proxied_udp');
  browser.show();
  assert.equal(window.shown, true);
  assert.deepEqual(browser.status, { state: 'open', cleanupFailed: false });
});

test('gallery bridge exists before initial navigation and reads the catalogue only for an authorized list request', async t => {
  const { create, catalogueReads } = fixture(t);
  load = async () => {
    assert.deepEqual([...invokeHandlers.keys()].sort(), ['private-credentials-change-password', 'private-credentials-create-unprotected-copy',
      'private-credentials-resume-password-change', 'private-credentials-touch-id-disable', 'private-credentials-touch-id-enable', 'private-credentials-touch-id-status',
      'private-gallery-ack-original-playback', 'private-gallery-add-source', 'private-gallery-check-source', 'private-gallery-connect-source', 'private-gallery-detail', 'private-gallery-disconnect-source', 'private-gallery-import-progress', 'private-gallery-import-video', 'private-gallery-list', 'private-gallery-play-original', 'private-gallery-protection',
      'private-gallery-refresh-video', 'private-gallery-regenerate', 'private-gallery-relocate-source', 'private-gallery-reset-playback-history', 'private-gallery-save', 'private-gallery-scan-source', 'private-gallery-set-custom-thumbnail', 'private-gallery-set-protection', 'private-gallery-sources']);
    assert.equal(ipcMain.listenerCount('private-gallery-lock'), 1);
    assert.equal(ipcMain.listenerCount('private-gallery-stop-original'), 1);
    assert.equal(ipcMain.listenerCount('private-gallery-cancel-source-connection'), 1);
    assert.equal(ipcMain.listenerCount('private-gallery-cancel-import'), 1);
    assert.equal(ipcMain.listenerCount('private-password-cancel'), 0);
    assert.equal(catalogueReads(), 0);
    const contents = windows[0].webContents;
    const page = await invokeHandlers.get('private-gallery-list')!(
      { sender: contents, senderFrame: contents.mainFrame }, { query: '', offset: 0 });
    assert.deepEqual(page, { status: 'ready', total: 0, offset: 0, items: [] });
  };
  await create();
  assert.equal(catalogueReads(), 1);
});

test('private source picker belongs to its window and close waits for its stale native result', async t => {
  const f = fixture(t);
  const sourceRoot = path.resolve(__dirname, '../tmp/synthetic-private-folder');
  t.mock.method(f.hub, 'readCatalogue', async () => ({ images: [{ ...NewImageElement(),
    hash: 'source-video', cleanName: 'Synthetic video', fileName: 'synthetic.mp4', screens: 3 }],
    inputDirs: { 0: { path: sourceRoot } } }));
  const browser = await f.create(); const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const page = await invokeHandlers.get('private-gallery-list')!(event, { query: '', offset: 0 }) as any;
  const selected = await invokeHandlers.get('private-gallery-detail')!(event, page.items[0].id) as any;
  let finish!: () => void; let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.defaultPath, sourceRoot);
    assert.deepEqual(options.properties, ['openDirectory', 'noResolveAliases', 'dontAddToRecent']);
    assert.equal(options.securityScopedBookmarks, false); started();
    await new Promise<void>(resolve => { finish = resolve; });
    return { canceled: false, filePaths: [sourceRoot] };
  });
  const generating = invokeHandlers.get('private-gallery-regenerate')!(event, {
    id: selected.item.id, revision: selected.item.revision });
  await ready;
  let closed = false; const closing = browser.close().then(() => { closed = true; });
  assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
  await Promise.resolve(); await Promise.resolve(); assert.equal(closed, false);
  finish();
  assert.deepEqual(await generating, { status: 'unavailable' }); await closing;
  assert.equal(browser.status.cleanupFailed, false);
});

for (const operation of ['source', 'thumbnail'] as const) {
  for (const failure of ['render-process-gone', 'unresponsive', 'destroyed'] as const) {
    test(`${failure} revokes a pending ${operation} picker and holds admission until native and storage drainage`, async t => {
      const f = fixture(t);
      const sourceRoot = path.resolve(__dirname, '../tmp/synthetic-private-folder');
      t.mock.method(f.hub, 'readCatalogue', async () => ({ images: [{ ...NewImageElement(),
        hash: 'source-video', cleanName: 'Synthetic video', fileName: 'synthetic.mp4', screens: 3 }],
        inputDirs: { 0: { path: sourceRoot } } }));
      let finishStorage!: () => void;
      f.delayLock(new Promise<void>(resolve => { finishStorage = resolve; }));
      const browser = await f.create(); const window = windows[0];
      const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
      const listing = invokeHandlers.get('private-gallery-list')!;
      const page = await listing(event, { query: '', offset: 0 }) as any;
      const selected = await invokeHandlers.get('private-gallery-detail')!(event, page.items[0].id) as any;
      const request = invokeHandlers.get(operation === 'source' ? 'private-gallery-regenerate' : 'private-gallery-set-custom-thumbnail')!;
      const selection = { id: selected.item.id, revision: selected.item.revision };
      let finishPicker!: () => void; let started!: () => void;
      const ready = new Promise<void>(resolve => { started = resolve; });
      t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
        assert.equal(owner, window);
        assert.equal(options.title, operation === 'source' ? 'Allow source folder access' : 'Choose video thumbnail');
        started(); await new Promise<void>(resolve => { finishPicker = resolve; });
        return { canceled: false, filePaths: [operation === 'source' ? sourceRoot : path.join(sourceRoot, 'chosen.png')] };
      });
      const pending = request(event, selection); await ready;
      let complete = false; void browser.closed.then(() => { complete = true; });
      const rejectReplacement = async () => {
        let checks = 0;
        const replacement = { isCurrent: () => { checks++; return true; } } as unknown as PrivateHubSession;
        await assert.rejects(PrivateHubBrowser.create({ hub: replacement, generation: 1,
          appDirectory: path.resolve(__dirname, '../src') }));
        assert.equal(checks, 0, 'The occupied private-browser slot must refuse another hub before reading its authority.');
        assert.equal(windows.length, 1);
      };
      try {
        if (failure === 'destroyed') { window.webContents.destroyed = true; }
        window.webContents.emit(failure);
        assert.equal(window.destroyed, true); assert.equal(f.hub.isCurrent(1), false); assert.equal(f.locks(), 1);
        assert.equal(invokeHandlers.size, 0);
        assert.deepEqual(await request(event, selection), { status: 'unavailable' });
        assert.deepEqual(await listing(event, { query: '', offset: 0 }), { status: 'unavailable' });
        assert.equal(complete, false); assert.equal(f.menu.releases, 0); assert.equal(f.menu.active, true);
        await rejectReplacement();
        finishPicker(); assert.deepEqual(await pending, { status: 'unavailable' });
        assert.equal(complete, false); assert.equal(f.menu.releases, 0);
        await rejectReplacement();
        finishStorage(); await browser.closed;
        assert.equal(browser.status.cleanupFailed, false); assert.equal(f.menu.releases, 1); assert.equal(app.quits, 0);
      } finally { finishPicker(); finishStorage(); await pending; await browser.closed; }
    });
  }
}

for (const stage of ['picker', 'confirmation'] as const) {
  test(`relocation native ${stage} is owned, excludes OS recents and cannot save after the window closes`, async t => {
    const f = fixture(t);
    const temporary = path.resolve(__dirname, '../tmp');
    await fs.mkdir(temporary, { recursive: true });
    const root = await fs.mkdtemp(path.join(temporary, 'browser-relocation-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const previousRoot = path.join(root, 'previous'); const nextRoot = path.join(root, 'next');
    await fs.mkdir(previousRoot); await fs.mkdir(nextRoot);
    await fs.writeFile(path.join(nextRoot, 'synthetic.mp4'), 'Synthetic');
    t.mock.method(f.hub, 'readCatalogue', async () => ({ images: [{ ...NewImageElement(), inputSource: 0,
      hash: 'source-video', cleanName: 'Synthetic video', fileName: 'synthetic.mp4', fileSize: 9, screens: 3 }],
      inputDirs: { 0: { path: previousRoot } } }));
    let writes = 0; t.mock.method(f.hub, 'relocateSource', async () => { writes++; return { status: 'relocated' }; });
    const browser = await f.create(); const window = windows[0];
    const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    const source = await invokeHandlers.get('private-gallery-sources')!(event) as any;
    let finish!: () => void; let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const held = async () => { started(); await new Promise<void>(resolve => { finish = resolve; }); };
    t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
      assert.equal(owner, window); assert.equal(options.defaultPath, previousRoot);
      assert.equal(options.title, 'Change source folder location');
      assert.match(options.message, /no files will be moved/);
      assert.deepEqual(options.properties, ['openDirectory', 'noResolveAliases', 'dontAddToRecent']);
      assert.equal(options.securityScopedBookmarks, false);
      if (stage === 'picker') { await held(); }
      return { canceled: false, filePaths: [nextRoot] };
    });
    t.mock.method(dialog, 'showMessageBox', async (owner: unknown, options: any) => {
      assert.equal(owner, window); assert.match(options.message, /1 video/); assert.ok(options.detail.includes(nextRoot));
      assert.deepEqual(options.buttons, ['Save location', 'Cancel']);
      assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1); assert.equal(options.noLink, true);
      if (stage === 'confirmation') { await held(); }
      return { response: 0 };
    });
    const work = invokeHandlers.get('private-gallery-relocate-source')!(event, source.items[0].id);
    await ready;
    let closed = false; const closing = browser.close().then(() => { closed = true; });
    assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
    await Promise.resolve(); assert.equal(closed, false); finish();
    assert.deepEqual(await work, { status: 'unavailable' }); await closing;
    assert.equal(writes, 0); assert.equal(browser.status.cleanupFailed, false);
  });
}

test('gallery lock removes its bridge before locking storage or destroying the renderer', async t => {
  const { create, bridgeAtLock, locks } = fixture(t);
  const browser = await create();
  const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const lock = ipcMain.listeners('private-gallery-lock')[0];
  let bridgeAtDestroy: string[] | undefined;
  const destroy = window.destroy.bind(window);
  window.destroy = () => {
    bridgeAtDestroy = [...invokeHandlers.keys(), ...ipcMain.eventNames().map(String)];
    destroy();
  };
  ipcMain.emit('private-gallery-lock', event);
  assert.equal(window.destroyed, true);
  assert.deepEqual(bridgeAtLock, [[]]);
  assert.deepEqual(bridgeAtDestroy, []);
  assert.equal(locks(), 1);
  lock(event);
  assert.equal(locks(), 1, 'retained callbacks cannot reenter a retired gallery');
  await browser.closed;
});

test('an unsafe gallery preload is refused before a window or bridge is created', async t => {
  const filesystem = require('node:fs');
  const originalStat = filesystem.lstatSync;
  const originalRealpath = filesystem.realpathSync.native;
  const preload = path.resolve(__dirname, '../private-gallery-preload.cjs');
  for (const unsafe of ['symlink', 'non-file', 'hard-link', 'non-canonical']) {
    const { create, locks } = fixture(t);
    try {
      filesystem.lstatSync = (file: unknown, ...args: unknown[]) => file === preload
        ? { isFile: () => unsafe !== 'non-file', isSymbolicLink: () => unsafe === 'symlink', nlink: unsafe === 'hard-link' ? 2 : 1 }
        : originalStat(file, ...args);
      filesystem.realpathSync.native = (file: unknown, ...args: unknown[]) => file === preload && unsafe === 'non-canonical'
        ? preload + '.unexpected' : originalRealpath(file, ...args);
      await assert.rejects(create(), { message: 'The private browser is unavailable.' });
      assert.equal(windows.length, 0, unsafe);
      assert.equal(invokeHandlers.size, 0, unsafe);
      assert.equal(ipcMain.listenerCount('private-gallery-lock'), 0, unsafe);
      assert.equal(locks(), 1, unsafe);
    } finally {
      filesystem.lstatSync = originalStat;
      filesystem.realpathSync.native = originalRealpath;
    }
  }
});

test('gallery preload failure synchronously retires the bridge and locks the hub', async t => {
  const { create, locks, bridgeAtLock } = fixture(t);
  const browser = await create();
  windows[0].webContents.emit('preload-error');
  assert.equal(windows[0].destroyed, true);
  assert.equal(locks(), 1);
  assert.deepEqual(bridgeAtLock, [[]]);
  await browser.closed;
});

test('network gate binds requests to this window, its exact entry page, and valid app/media routes', async t => {
  const { create } = fixture(t);
  const browser = await create();
  const isolated = sessions[0];
  const allowed = (url: string, changes: Record<string, unknown> = {}) => {
    let result: { cancel: boolean };
    isolated.request({ url, method: 'GET', webContentsId: windows[0].webContents.id, resourceType: 'image', ...changes }, (value: { cancel: boolean }) => { result = value; });
    return !result!.cancel;
  };
  assert.equal(allowed('theatrum://app/media/thumbnails/video.jpg'), true);
  assert.equal(allowed('theatrum://app/index.html', { resourceType: 'mainFrame' }), true);
  assert.equal(allowed('theatrum://app/app.js', { resourceType: 'mainFrame' }), false);
  assert.equal(allowed('theatrum://app/index.html', { webContentsId: 999 }), false);
  assert.equal(allowed('theatrum://app/index.html', { method: 'POST' }), false);
  for (const url of ['http://localhost:4200/', 'https://example.invalid/', 'ws://localhost:4200/', 'file:///private/source.mp4',
    'theatrum://other/index.html', 'theatrum://app/media/clips/secret.json']) { assert.equal(allowed(url), false); }
  await browser.close();
  assert.equal(allowed('theatrum://app/index.html'), false, 'retired session keeps denying requests');
});

test('denies permissions, devices, capture, downloads, navigation, popup, and title changes', async t => {
  const { create } = fixture(t); await create();
  const isolated = sessions[0]; const contents = windows[0].webContents;
  assert.equal(isolated.permissionCheck(), false);
  assert.equal(isolated.devicePermission(), false);
  isolated.permissions(null, 'media', (allowed: boolean) => assert.equal(allowed, false));
  isolated.display({}, (streams: unknown) => assert.deepEqual(streams, {}));
  let prevented = 0;
  const event = { preventDefault: () => { prevented++; } };
  isolated.emit('will-download', event);
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview', 'page-title-updated']) { contents.emit(name, event); }
  assert.equal(prevented, 6);
  assert.deepEqual(contents.popup(), { action: 'deny' });
  isolated.headers({ requestHeaders: { Cookie: 'private-cookie', Authorization: 'private-auth', Referer: 'private-title', Range: 'bytes=1-2' } },
    (value: { requestHeaders: unknown }) => assert.deepEqual(value.requestHeaders, { Range: 'bytes=1-2' }));
});

test('retired session callbacks keep denying access while a replacement gallery is open', async t => {
  const first = fixture(t); const browser = await first.create();
  const retired = sessions[0]; const oldContents = windows[0].webContents;
  const details = { isMainFrame: true, requestingUrl: 'theatrum://app/index.html' };
  const denied = async (contents: MockContents) => {
    let permissionCalls = 0; let requestCalls = 0; let headerCalls = 0; let captureCalls = 0;
    retired.permissions(contents, 'fullscreen', (allowed: boolean) => { permissionCalls++; assert.equal(allowed, false); }, details);
    assert.equal(retired.permissionCheck(contents, 'fullscreen', 'theatrum://app', details), false);
    assert.equal(retired.devicePermission(), false);
    retired.display({}, (streams: unknown) => { captureCalls++; assert.deepEqual(streams, {}); });
    retired.request({ url: details.requestingUrl, method: 'GET', resourceType: 'mainFrame', webContentsId: contents.id },
      (value: unknown) => { requestCalls++; assert.deepEqual(value, { cancel: true }); });
    retired.headers({ requestHeaders: { Cookie: 'synthetic', authorization: 'synthetic',
      'Proxy-Authorization': 'synthetic', REFERER: 'synthetic', Range: 'bytes=1-2' } },
    (value: unknown) => { headerCalls++; assert.deepEqual(value, { cancel: true, requestHeaders: { Range: 'bytes=1-2' } }); });
    let prevented = 0;
    retired.emit('will-download', { preventDefault: () => { prevented++; } });
    assert.deepEqual([permissionCalls, requestCalls, headerCalls, captureCalls, prevented], [1, 1, 1, 1, 1]);
    assert.equal((await retired.handler(new Request(details.requestingUrl, { method: 'HEAD' }))).status, 404);
  };
  await browser.close();
  await denied(oldContents);
  const second = fixture(t); const replacement = await second.create();
  assert.notEqual(sessions[0], retired);
  await denied(windows[0].webContents);
  assert.equal(sessions[0].permissionCheck(windows[0].webContents, 'fullscreen', 'theatrum://app', details), true);
  assert.deepEqual(replacement.status, { state: 'open', cleanupFailed: false });
  assert.equal(second.menu.active, true);
  await replacement.close();
});

test('lock synchronously destroys the private renderer without waiting for storage or renderer acknowledgement', async t => {
  const { create, delayLock, locks } = fixture(t);
  let release: () => void;
  delayLock(new Promise(resolve => { release = resolve; }));
  const browser = await create();
  let closed = false;
  const pending = browser.close().then(() => { closed = true; });
  assert.equal(windows[0].destroyed, true);
  assert.equal(windows[0].hidden, true);
  assert.equal(browser.status.state, 'closed');
  assert.equal(locks(), 1);
  assert.throws(() => browser.show());
  await Promise.resolve(); assert.equal(closed, false);
  release!(); await pending;
  await browser.close(); assert.equal(locks(), 1);
  assert.deepEqual(sessions[0].cleanups.sort(), ['auth', 'cache', 'code', 'connections', 'data', 'dns']);
});

test('external store/session revocation destroys immediately without recursively locking the hub', async t => {
  const { create, hub, locks } = fixture(t); const browser = await create();
  await hub.lock();
  assert.equal(windows[0].destroyed, true);
  await browser.closed;
  assert.equal(locks(), 1);
});

for (const event of ['suspend', 'lock-screen', 'shutdown', 'render-process-gone', 'preload-error', 'unresponsive', 'destroyed', 'closed']) {
  test(`${event} revokes hub access and destroys private content`, async t => {
    const { create, locks } = fixture(t); const browser = await create();
    if (['suspend', 'lock-screen', 'shutdown'].includes(event)) { powerMonitor.emit(event); }
    else if (event === 'closed') { windows[0].emit(event); }
    else { windows[0].webContents.emit(event); }
    assert.equal(windows[0].destroyed, true); assert.equal(locks(), 1);
    await browser.closed;
  });
}

test('quit waits for owned storage drain after immediate revocation', async t => {
  const { create, delayLock } = fixture(t);
  let release: () => void; delayLock(new Promise(resolve => { release = resolve; }));
  const browser = await create(); let prevented = false;
  app.emit('before-quit', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true); assert.equal(windows[0].destroyed, true); assert.equal(app.quits, 0);
  release!(); await browser.closed; await Promise.resolve();
  assert.equal(app.quits, 1);
});

test('externally owned gallery revokes immediately and drains without a competing system or quit observer', async t => {
  const { create, delayLock } = fixture(t);
  let release!: () => void;
  delayLock(new Promise(resolve => { release = resolve; }));
  const controller = new AbortController();
  const browser = await create({ lifecycle: 'external', signal: controller.signal });
  for (const event of ['suspend', 'lock-screen', 'shutdown']) {
    assert.equal(powerMonitor.listenerCount(event), 0);
  }
  assert.equal(app.listenerCount('before-quit'), 0);
  let complete = false;
  void browser.closed.then(() => { complete = true; });
  controller.abort();
  assert.equal(windows[0].destroyed, true);
  await Promise.resolve();
  assert.equal(complete, false);
  assert.equal(app.quits, 0);
  release(); await browser.closed;
  assert.equal(complete, true);
  assert.equal(app.quits, 0);
});

test('externally owned gallery requires a real abort lifetime before creating native resources', async t => {
  const { create, locks } = fixture(t);
  await assert.rejects(create({ lifecycle: 'external' }));
  assert.equal(sessions.length, 0);
  assert.equal(windows.length, 0);
  assert.equal(locks(), 0);
});

test('failed cleanup attempts all other clearing steps and never reuses the retired partition', async t => {
  const first = fixture(t); const browser = await first.create(); const partition = partitions.at(-1);
  cleanupError = true; await browser.close();
  assert.deepEqual(browser.status, { state: 'closed', cleanupFailed: true });
  assert.equal(sessions[0].cleanups.length, 6);
  const second = fixture(t); const replacement = await second.create();
  assert.notEqual(partitions.at(-1), partition); await replacement.close();
});

test('unexpected persistent session is neither adopted nor cleared and the private hub locks', async t => {
  const { create, locks } = fixture(t); persistent = true;
  await assert.rejects(create(), { message: 'The private browser is unavailable.' });
  assert.equal(locks(), 1); assert.equal(windows.length, 0); assert.equal(sessions[0].cleanups.length, 0);
  assert.equal(sessions[0].preloads, undefined);
});

test('window creation or entry loading failure locks and disposes partial state', async t => {
  const first = fixture(t); createError = true; await assert.rejects(first.create()); assert.equal(first.locks(), 1);
  const second = fixture(t); load = async () => { throw new Error('private source details'); };
  await assert.rejects(second.create(), { message: 'The private browser is unavailable.' });
  assert.equal(windows[0].destroyed, true); assert.equal(second.locks(), 1);
});

test('revocation while entry loading is pending prevents late startup from restoring the window', async t => {
  const { create, hub } = fixture(t);
  let release: () => void; load = () => new Promise(resolve => { release = resolve; });
  const opening = create(); const rejected = assert.rejects(opening);
  while (windows.length === 0) { await new Promise(resolve => setImmediate(resolve)); }
  await hub.lock(); assert.equal(windows[0].destroyed, true); release!(); await rejected;
});

test('an invalid entry directory is refused before creating a private renderer', async t => {
  const { hub, locks } = fixture(t);
  await assert.rejects(PrivateHubBrowser.create({ hub, generation: 1, appDirectory: path.join(__dirname, 'absent-private-app') }));
  assert.equal(windows.length, 0);
  assert.equal(locks(), 1);
});

test('repeated quit requests cannot bypass pending storage cleanup or resume quit twice', async t => {
  const { create, delayLock } = fixture(t);
  let release: () => void; delayLock(new Promise(resolve => { release = resolve; }));
  const browser = await create(); let prevented = 0;
  const event = { preventDefault: () => { prevented++; } };
  app.emit('before-quit', event); app.emit('before-quit', event);
  assert.equal(prevented, 2); assert.equal(app.quits, 0);
  release!(); await browser.closed; await Promise.resolve();
  assert.equal(app.quits, 1); assert.equal(app.listenerCount('before-quit'), 0);
});

test('quit during an already-started close still waits for its storage drain', async t => {
  const { create, delayLock } = fixture(t);
  let release: () => void; delayLock(new Promise(resolve => { release = resolve; }));
  const browser = await create(); const pending = browser.close(); let prevented = false;
  app.emit('before-quit', { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true); assert.equal(app.quits, 0);
  release!(); await pending; await Promise.resolve(); assert.equal(app.quits, 1);
});

test('failed native destruction retains admission until the old renderer is actually destroyed', async t => {
  const { create, hub } = fixture(t); const browser = await create(); const window = windows[0];
  const destroy = window.destroy.bind(window);
  window.destroy = () => { throw new Error('Synthetic native destruction failure'); };
  await browser.close();
  assert.equal(window.hidden, true); assert.equal(window.destroyed, false);
  assert.equal(browser.status.cleanupFailed, true); assert.equal(hub.isCurrent(1), false);
  const replacement = { isCurrent: () => true } as unknown as PrivateHubSession;
  await assert.rejects(PrivateHubBrowser.create({ hub: replacement, generation: 1, appDirectory: path.resolve(__dirname, '../src') }));
  window.destroy = destroy; window.destroy();
});

test('a renderer crash with failed native destruction quarantines the menu and keeps replacement admission sealed', async t => {
  const f = fixture(t); const browser = await f.create(); const window = windows[0];
  const destroy = window.destroy.bind(window);
  window.destroy = () => { throw new Error('Synthetic native destruction failure'); };
  try {
    window.webContents.emit('render-process-gone');
    await browser.closed;
    assert.equal(f.hub.isCurrent(1), false); assert.equal(window.hidden, true); assert.equal(window.destroyed, false);
    assert.equal(browser.status.cleanupFailed, true); assert.equal(f.menu.active, true); assert.equal(f.menu.releases, 0);
    let checks = 0;
    const replacement = { isCurrent: () => { checks++; return true; } } as unknown as PrivateHubSession;
    await assert.rejects(PrivateHubBrowser.create({ hub: replacement, generation: 1, appDirectory: path.resolve(__dirname, '../src') }));
    assert.equal(checks, 0); assert.equal(windows.length, 1);
    window.destroy = destroy; window.destroy();
    assert.equal(f.menu.releases, 0); assert.equal(f.menu.quarantines, 1); assert.equal(app.quits, 0);
  } finally { window.destroy = destroy; if (!window.destroyed) { window.destroy(); } }
});

test('a proxy configuration that permits direct fallback prevents private renderer creation', async t => {
  const { create, locks } = fixture(t); proxyRoute = 'DIRECT';
  await assert.rejects(create());
  assert.equal(windows.length, 0); assert.equal(locks(), 1);
});

async function passwordPrompt(lifecycle: PrivateHubLifecycle = 'standalone') {
  const controller = new AbortController();
  let failed: unknown;
  const pending = PrivateHubBrowser.requestPassword({ signal: controller.signal, isCurrent: () => true, lifecycle });
  void pending.catch(error => { failed = error; });
  while (!windows[0]?.shown) {
    if (failed) { throw failed; }
    await new Promise(resolve => setImmediate(resolve));
  }
  const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  return { controller, pending, window, event, isolated: sessions[0] };
}

test('password submission destroys the prompt and removes IPC before releasing credentials after cleanup', async t => {
  fixture(t);
  const { pending, window, event, isolated } = await passwordPrompt();
  assert.equal(window.options.webPreferences.preload, path.resolve(__dirname, '../private-password-preload.cjs'));
  assert.deepEqual([...invokeHandlers.keys()], ['private-password-submit', 'private-password-touch-id-available', 'private-password-touch-id']);
  assert.equal(ipcMain.listenerCount('private-gallery-lock'), 0);
  assert.deepEqual(isolated.preloads, []);
  assert.equal((await isolated.handler(new Request('theatrum://app/media/thumbnails/video.jpg'))).status, 404);
  let release: () => void;
  isolated.clearData = () => new Promise(resolve => { release = resolve; });
  let returned = false; void pending.then(() => { returned = true; });
  assert.equal(invokeHandlers.get('private-password-submit')!(event, '  synthetic password  '), true);
  assert.equal(window.destroyed, true);
  assert.equal(invokeHandlers.size, 0);
  assert.equal(ipcMain.listenerCount('private-password-cancel'), 0);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(returned, false);
  release!();
  assert.equal(await pending, '  synthetic password  ');
});

for (const failure of ['render-process-gone', 'unresponsive', 'destroyed'] as const) {
  test(`password ${failure} rejects a late credential submission and waits for native cleanup`, async t => {
    const f = fixture(t);
    const { pending, window, event, isolated } = await passwordPrompt('external');
    const submit = invokeHandlers.get('private-password-submit')!;
    let finish!: () => void;
    isolated.clearData = () => new Promise<void>(resolve => { finish = resolve; });
    let returned = false; void pending.then(() => { returned = true; });
    if (failure === 'destroyed') { window.webContents.destroyed = true; }
    window.webContents.emit(failure);
    assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
    assert.equal(submit(event, 'Synthetic stale credential'), false);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(returned, false); assert.equal(f.menu.releases, 0);
    finish();
    assert.equal(await pending, undefined); assert.equal(f.menu.releases, 1); assert.equal(app.quits, 0);
  });
}

test('externally owned password prompt clears on parent abort without retrying application quit', async t => {
  fixture(t);
  const { pending, window, controller, isolated } = await passwordPrompt('external');
  for (const event of ['suspend', 'lock-screen', 'shutdown']) {
    assert.equal(powerMonitor.listenerCount(event), 0);
  }
  assert.equal(app.listenerCount('before-quit'), 0);
  let release!: () => void;
  isolated.clearData = () => new Promise(resolve => { release = resolve; });
  let complete = false;
  void pending.then(() => { complete = true; });
  controller.abort();
  assert.equal(window.destroyed, true);
  assert.equal(invokeHandlers.size, 0);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(complete, false);
  assert.equal(app.quits, 0);
  release();
  assert.equal(await pending, undefined);
  assert.equal(app.quits, 0);
});

test('prompt cancel, system lock, and external cancellation clear the window without a credential result', async t => {
  for (const action of ['cancel', 'lock', 'abort']) {
    fixture(t);
    const { pending, window, event, controller } = await passwordPrompt();
    if (action === 'cancel') { ipcMain.emit('private-password-cancel', event); }
    else if (action === 'lock') { powerMonitor.emit('lock-screen'); }
    else { controller.abort(); }
    assert.equal(window.destroyed, true, action);
    assert.equal(await pending, undefined, action);
  }
});

test('failed prompt cleanup never releases a submitted password', async t => {
  fixture(t);
  const { pending, window, event } = await passwordPrompt();
  const rejected = assert.rejects(pending, (error: Error) => {
    assert.equal(error.message, 'The private browser is unavailable.');
    assert.equal(isPrivateBrowserDisposedFailure(error), false); return true;
  });
  cleanupError = true;
  invokeHandlers.get('private-password-submit')!(event, 'synthetic secret');
  await rejected;
  assert.equal(window.destroyed, true);
});

test('final credential handoff rechecks abort after a reentrant authority callback', async t => {
  fixture(t);
  const controller = new AbortController();
  const pending = PrivateHubBrowser.requestPassword({ signal: controller.signal, isCurrent: () => {
    if (windows[0]?.destroyed) { controller.abort(); }
    return true;
  } });
  while (!windows[0]?.shown) { await new Promise(resolve => setImmediate(resolve)); }
  const contents = windows[0].webContents;
  invokeHandlers.get('private-password-submit')!({ sender: contents, senderFrame: contents.mainFrame }, 'synthetic password');
  assert.equal(await pending, undefined);
});

test('only proven-clean factory failures receive the main-only disposed classification', async t => {
  const { create } = fixture(t);
  load = async () => { throw new Error('synthetic startup failure'); };
  await assert.rejects(create(), (error: Error) => {
    assert.equal(isPrivateBrowserDisposedFailure(error), true); return true;
  });
  assert.equal(isPrivateBrowserDisposedFailure(new Error('The private browser is unavailable.')), false);
});

test('preload failure retires the credential window and revokes its IPC', async t => {
  fixture(t);
  const { pending, window } = await passwordPrompt();
  window.webContents.emit('preload-error');
  assert.equal(window.destroyed, true);
  assert.equal(await pending, undefined);
  assert.equal(invokeHandlers.size, 0);
});

test('additional main transition cancellation synchronously destroys an unlocked capsule', async t => {
  const { create, locks } = fixture(t);
  const controller = new AbortController();
  const browser = await create({ signal: controller.signal, isAuthorized: () => true });
  controller.abort();
  assert.equal(windows[0].destroyed, true);
  assert.equal(locks(), 1);
  await browser.closed;
});

test('main authority denial or failure blocks late entry delivery and showing a capsule', async t => {
  const { create } = fixture(t);
  let allowed = true;
  const browser = await create({ isAuthorized: () => { if (!allowed) { throw new Error('private diagnostics'); } return true; } });
  allowed = false;
  assert.throws(() => browser.show(), { message: 'The private browser is unavailable.' });
  assert.equal((await sessions[0].handler(new Request('theatrum://app/index.html'))).status, 404);
  await browser.close();
});

for (const failure of ['false', 'throw'] as const) {
  for (const observation of ['timer', 'native-input', 'request'] as const) {
    test(`${observation} retires the complete browser when main authority becomes ${failure} without an abort`, async t => {
      const { performance } = await import('node:perf_hooks');
      let now = 0;
      t.mock.method(performance, 'now', () => now);
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const f = fixture(t);
      const transition = new AbortController();
      let authorized = true;
      t.mock.method(f.hub, 'readProtection', async () => ({ autoLockMinutes: observation === 'timer' ? 1 : 0 }));
      const browser = await f.create({ signal: transition.signal, isAuthorized: () => {
        if (authorized) { return true; }
        if (failure === 'throw') { throw new Error('Synthetic private authority diagnostics'); }
        return false;
      } });
      browser.show();
      const window = windows[0];
      const isolated = sessions[0];
      const sourceSignal = f.hub.revocationSignal(1);
      authorized = false;
      assert.equal(transition.signal.aborted, false);
      assert.equal(sourceSignal.aborted, false);
      now = 30_000;
      if (observation === 'timer') {
        // Fire early to prove authority loss itself, not deadline expiry, locks.
        t.mock.timers.tick(60_000);
      } else if (observation === 'native-input') {
        let prevented = false;
        window.webContents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown' });
        assert.equal(prevented, true);
      } else {
        let cancelled = false;
        isolated.request({ url: 'theatrum://app/index.html', method: 'GET',
          webContentsId: window.webContents.id, resourceType: 'mainFrame' }, (result: { cancel: boolean }) => { cancelled = result.cancel; });
        assert.equal(cancelled, true);
      }
      assert.equal(window.destroyed, true);
      assert.equal(window.hidden, true);
      assert.equal(f.locks(), 1);
      assert.equal(sourceSignal.aborted, true);
      assert.equal(transition.signal.aborted, false, 'The browser owns revocation; it does not mutate its caller signal');
      assert.equal(invokeHandlers.size, 0);
      assert.deepEqual(f.bridgeAtLock, [[]]);
      await browser.closed;
      assert.deepEqual(browser.status, { state: 'closed', cleanupFailed: false });
      assert.deepEqual(isolated.cleanups.sort(), ['auth', 'cache', 'code', 'connections', 'data', 'dns']);
      authorized = true;
      assert.throws(() => browser.show(), { message: 'The private browser is unavailable.' });
      assert.equal((await isolated.handler(new Request('theatrum://app/index.html'))).status, 404);
      t.mock.timers.tick(120_000);
      assert.equal(f.locks(), 1);
    });
  }
}

test('loads encrypted protection before creating a renderer and fails closed on damaged settings', async t => {
  const f = fixture(t);
  t.mock.method(f.hub, 'readProtection', async () => {
    assert.equal(windows.length, 0);
    throw new Error('private settings diagnostics');
  });
  await assert.rejects(f.create(), /private browser is unavailable/);
  assert.equal(windows.length, 0);
  assert.equal(f.locks(), 1);
});

test('a revoked slow protection read cannot create a late private window', async t => {
  const f = fixture(t);
  let finish!: () => void;
  t.mock.method(f.hub, 'readProtection', async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    return { autoLockMinutes: 1 };
  });
  const pending = f.create();
  const rejected = assert.rejects(pending);
  await f.hub.lock();
  finish(); await rejected;
  assert.equal(windows.length, 0);
});

test('native key and deliberate mouse activity renews the timer while requests and mouse movement do not', async t => {
  const { performance } = await import('node:perf_hooks');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t);
  t.mock.method(f.hub, 'readProtection', async () => ({ autoLockMinutes: 1 }));
  const browser = await f.create();
  const contents = windows[0].webContents;
  const event = { preventDefault: () => assert.fail('current input must be accepted') };
  now = 40_000;
  contents.emit('before-input-event', event, { type: 'keyDown' });
  now = 80_000;
  contents.emit('before-mouse-event', event, { type: 'mouseDown' });
  now = 120_000;
  contents.emit('before-mouse-event', event, { type: 'mouseWheel' });
  now = 175_000;
  contents.emit('before-mouse-event', event, { type: 'mouseMove' });
  const ipcEvent = { sender: contents, senderFrame: contents.mainFrame };
  assert.deepEqual(await invokeHandlers.get('private-gallery-protection')!(ipcEvent), { status: 'ready', autoLockMinutes: 1 });
  now = 180_000;
  t.mock.timers.tick(60_000);
  assert.equal(windows[0].destroyed, true);
  assert.equal(f.locks(), 1);
  await browser.closed;
});

test('an overdue setting change or native input cannot revive an unlocked hub', async t => {
  const { performance } = await import('node:perf_hooks');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const f = fixture(t);
  t.mock.method(f.hub, 'readProtection', async () => ({ autoLockMinutes: 1 }));
  const browser = await f.create();
  const contents = windows[0].webContents;
  const change = invokeHandlers.get('private-gallery-set-protection')!;
  now = 60_001;
  let prevented = false;
  contents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown' });
  assert.equal(prevented, true);
  assert.deepEqual(await change({ sender: contents, senderFrame: contents.mainFrame }, { autoLockMinutes: 0 }), { status: 'unavailable' });
  assert.equal(windows[0].destroyed, true);
  await browser.closed;
});

test('saved Off and timeout changes apply to the live main timer without resetting elapsed activity', async t => {
  const { performance } = await import('node:perf_hooks');
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const f = fixture(t);
  const browser = await f.create();
  const contents = windows[0].webContents;
  const ipcEvent = { sender: contents, senderFrame: contents.mainFrame };
  const change = invokeHandlers.get('private-gallery-set-protection')!;
  now = 100_000;
  assert.deepEqual(await change(ipcEvent, { autoLockMinutes: 0 }), { status: 'saved', autoLockMinutes: 0 });
  now = 600_000;
  assert.equal((await invokeHandlers.get('private-gallery-protection')!(ipcEvent) as any).status, 'ready');
  // Turning on a shorter timeout after inactivity locks immediately unless the
  // change was preceded by genuine input (as it is during ordinary UI use).
  assert.deepEqual(await change(ipcEvent, { autoLockMinutes: 1 }), { status: 'unavailable' });
  assert.equal(windows[0].destroyed, true);
  await browser.closed;
});


test('unprotected copy picker is window-owned, avoids recent documents, and drains a stale selection on close', async t => {
  const f = fixture(t);
  let finish!: () => void; let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  let receivedSignal!: AbortSignal;
  Object.assign(f.hub, { createUnprotectedCopy: async (_generation: number, _value: unknown, _current: () => boolean,
    options: { chooseDestination: () => Promise<string | undefined>; signal: AbortSignal }) => {
    receivedSignal = options.signal; await options.chooseDestination(); return 'copied';
  } });
  const browser = await f.create(); const window = windows[0];
  const destination = path.resolve(__dirname, '../tmp/synthetic-unprotected-copy');
  t.mock.method(dialog, 'showSaveDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Create unprotected copy');
    assert.equal(options.defaultPath, 'Unprotected hub');
    assert.deepEqual(options.properties, ['createDirectory', 'dontAddToRecent']);
    assert.equal(options.securityScopedBookmarks, false); started();
    await new Promise<void>(resolve => { finish = resolve; });
    return { canceled: false, filePath: destination };
  });
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const copying = invokeHandlers.get('private-credentials-create-unprotected-copy')!(event, { password: 'Synthetic', acknowledge: true });
  await ready;
  let closed = false; const closing = browser.close().then(() => { closed = true; });
  assert.equal(window.destroyed, true); assert.equal(receivedSignal.aborted, true);
  await Promise.resolve(); await Promise.resolve(); assert.equal(closed, false);
  finish(); assert.deepEqual(await copying, { status: 'unavailable' }); await closing;
  assert.equal(browser.status.cleanupFailed, false);
});


test('private native controls precede renderer allocation and restore only after renderer and storage drainage', async t => {
  const f = fixture(t); let finish!: () => void;
  f.delayLock(new Promise<void>(resolve => { finish = resolve; }));
  t.mock.method(f.hub, 'readProtection', async () => {
    assert.equal(f.menu.active, true); assert.equal(windows.length, 0); return { autoLockMinutes: 5 };
  });
  const browser = await f.create(); const closing = browser.close();
  assert.equal(windows[0].destroyed, true); assert.equal(f.menu.active, true); assert.equal(f.menu.releases, 0);
  finish(); await closing; assert.equal(f.menu.releases, 1); assert.equal(f.menu.active, false);
});

test('clipboard shortcuts and context menus are blocked natively while explicit paste and selection stay scoped', async t => {
  const f = fixture(t); await f.create(); const contents = windows[0].webContents;
  const primary = process.platform === 'darwin' ? { meta: true } : { control: true };
  let prevented = 0; const event = { preventDefault: () => { prevented++; } };
  for (const key of ['c', 'x', 'e', 's', 'p']) { contents.emit('before-input-event', event, { type: 'keyDown', key, ...primary }); }
  contents.emit('context-menu', event); assert.equal(prevented, 6);
  contents.emit('before-input-event', event, { type: 'keyDown', key: 'v', ...primary });
  contents.emit('before-input-event', event, { type: 'keyUp', key: 'v', ...primary });
  contents.emit('before-input-event', event, { type: 'keyDown', key: 'a', ...primary });
  assert.equal(contents.pastes, 1); assert.equal(contents.selections, 1);
  contents.focused = false;
  f.menu.callbacks.onPaste(); f.menu.callbacks.onSelectAll();
  assert.equal(contents.pastes, 1); assert.equal(contents.selections, 1);
  contents.focused = true; f.menu.callbacks.onPaste(); f.menu.callbacks.onSelectAll();
  assert.equal(contents.pastes, 2); assert.equal(contents.selections, 2);
});

test('close shortcut and private menu action use the owned browser lock lifecycle', async t => {
  const f = fixture(t); const browser = await f.create(); const contents = windows[0].webContents;
  const primary = process.platform === 'darwin' ? { meta: true } : { control: true };
  let prevented = false;
  contents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown', key: 'w', ...primary });
  assert.equal(prevented, true); assert.equal(windows[0].destroyed, true); await browser.closed;
  assert.equal(f.locks(), 1); assert.equal(f.menu.releases, 1);
});

test('observing replacement of the private application menu retires and quarantines the browser', async t => {
  const f = fixture(t); const browser = await f.create(); f.menu.owned = false;
  assert.throws(() => browser.show(), /unavailable/); await browser.closed;
  assert.equal(windows[0].destroyed, true); assert.equal(browser.status.cleanupFailed, true);
  assert.equal(f.menu.releases, 0); assert.equal(f.menu.quarantines, 1);
});

test('failed private cleanup never restores the ordinary application menu', async t => {
  const f = fixture(t); const browser = await f.create(); cleanupError = true; await browser.close();
  assert.equal(browser.status.cleanupFailed, true); assert.equal(f.menu.releases, 0); assert.equal(f.menu.quarantines, 1);
});

test('menu restoration failure is part of private cleanup failure', async t => {
  const f = fixture(t); const browser = await f.create(); f.menu.releaseError = true; await browser.close();
  assert.equal(browser.status.cleanupFailed, true);
});

test('password prompt uses the same native copy protections and restores its menu after cancellation', async t => {
  const f = fixture(t); const controller = new AbortController();
  const prompting = PrivateHubBrowser.requestPassword({ signal: controller.signal, isCurrent: () => true });
  while (windows.length === 0) { await new Promise(resolve => setImmediate(resolve)); }
  const contents = windows[0].webContents; let prevented = false;
  const primary = process.platform === 'darwin' ? { meta: true } : { control: true };
  contents.emit('before-input-event', { preventDefault: () => { prevented = true; } }, { type: 'keyDown', key: 'c', ...primary });
  assert.equal(contents.ignoredMenuShortcuts, true); assert.equal(prevented, true); assert.equal(f.menu.callbacks.kind, 'password');
  f.menu.callbacks.onClose(); assert.equal(await prompting, undefined); assert.equal(f.menu.releases, 1);
});


test('closed browser callbacks cannot paste, select or falsely quarantine menu restoration', async t => {
  const f = fixture(t); let finish!: () => void;
  f.delayLock(new Promise<void>(resolve => { finish = resolve; }));
  const browser = await f.create(); const contents = windows[0].webContents; const closing = browser.close();
  f.menu.callbacks.onPaste(); f.menu.callbacks.onSelectAll();
  // A late retired-session resource callback must deny access without reading a restoring menu.
  f.menu.owned = false;
  assert.equal((await sessions[0].handler(new Request('theatrum://app/index.html'))).status, 404);
  assert.equal(contents.pastes, 0); assert.equal(contents.selections, 0);
  f.menu.owned = true; finish(); await closing;
  assert.equal(browser.status.cleanupFailed, false); assert.equal(f.menu.releases, 1);
});

test('native edit failures retire and quarantine the private browser', async t => {
  const f = fixture(t); const browser = await f.create();
  t.mock.method(windows[0].webContents, 'paste', () => { throw new Error('Synthetic native edit failure'); });
  assert.throws(() => f.menu.callbacks.onPaste()); await browser.closed;
  assert.equal(windows[0].destroyed, true); assert.equal(browser.status.cleanupFailed, true); assert.equal(f.menu.quarantines, 1);
});

for (const ambiguous of [false, true]) {
  test('native menu installation failure is ' + (ambiguous ? 'quarantined' : 'safely disposed before mutation'), async t => {
    const f = fixture(t); const error = new Error('Synthetic menu installation failure');
    t.mock.method(nativeMenus, 'acquirePrivateNativeMenu', () => { throw error; });
    t.mock.method(nativeMenus, 'isPrivateNativeMenuCleanupFailure', value => value === error && ambiguous);
    await assert.rejects(f.create(), value => isPrivateBrowserDisposedFailure(value) === !ambiguous);
    assert.equal(windows.length, 0); assert.equal(f.menu.releases, 0);
  });
}


test('externally initiated lock retains the private menu until captured generation storage drainage completes', async t => {
  const f = fixture(t); let finish!: () => void;
  f.delayLock(new Promise<void>(resolve => { finish = resolve; }));
  const browser = await f.create(); let closed = false;
  void browser.closed.then(() => { closed = true; });
  const locking = f.hub.lock(); assert.equal(windows[0].destroyed, true);
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
  assert.equal(closed, false); assert.equal(f.menu.releases, 0); assert.equal(f.locks(), 1);
  finish(); await Promise.all([locking, browser.closed]);
  assert.equal(f.menu.releases, 1); assert.equal(browser.status.cleanupFailed, false);
});

test('late external storage cleanup failure quarantines rather than restores the application menu', async t => {
  const f = fixture(t); let fail!: (error: Error) => void;
  f.delayLock(new Promise<void>((_resolve, reject) => { fail = reject; }));
  const browser = await f.create(); const locking = assert.rejects(f.hub.lock(), /Synthetic/);
  assert.equal(windows[0].destroyed, true); assert.equal(f.menu.releases, 0);
  fail(new Error('Synthetic external storage failure')); await Promise.all([locking, browser.closed]);
  assert.equal(browser.status.cleanupFailed, true); assert.equal(f.menu.releases, 0); assert.equal(f.menu.quarantines, 1);
});


const conversionReview = { videos: 2, availablePreviews: 4, previewBytes: 2048,
  missingPreviews: { thumbnail: 0, filmstrip: 0, 'clip-poster': 0, clip: 0 } };

async function conversionPrompt(options: Partial<import('./private-hub-browser').PrivateConversionPromptOptions> = {}) {
  const controller = new AbortController();
  let retirements = 0;
  const pending = PrivateHubBrowser.requestConversion({
    review: conversionReview, signal: controller.signal, isCurrent: () => true,
    onRetire: () => { retirements++; }, start: async () => undefined, ...options,
  });
  for (let turn = 0; !windows[0]?.shown && turn < 100; turn++) { await new Promise(resolve => setImmediate(resolve)); }
  assert.equal(windows[0]?.shown, true);
  const window = windows[0];
  const contents = window.webContents;
  return { pending, window, controller, event: { sender: contents, senderFrame: contents.mainFrame }, retirements: () => retirements };
}

test('creation uses isolated form-only routes and returns credentials only after browser cleanup', async t => {
  const f = fixture(t);
  const prepared = { directory: '/synthetic/synthetic-created-hub', password: 'synthetic creation password' };
  let pickerCalls = 0;
  t.mock.method(dialog, 'showOpenDialog', async (window, options) => {
    pickerCalls++;
    assert.equal(window, windows[0]);
    assert.deepEqual(options, { title: 'Create private copy',
      message: 'Choose a folder to contain the encrypted copy. A new “Private hub” subfolder will be created; existing files will not be replaced.',
      buttonLabel: 'Create private copy here',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'], securityScopedBookmarks: false });
    return { canceled: false, filePaths: ['/synthetic/selected-parent'] };
  });
  t.mock.method(conversionDestination, 'privateConversionDestination', async parent => {
    assert.equal(parent, '/synthetic/selected-parent'); return prepared.directory;
  });
  const prompt = await conversionPrompt({ start: async (password, allowMissing, progress, select) => {
    assert.equal(password, prepared.password); assert.equal(allowMissing, false);
    assert.equal(await select(), prepared.directory);
    progress({ stage: 'verifying', completed: 4, total: 5 });
    return prepared;
  } });
  assert.equal(f.menu.callbacks.kind, 'conversion');
  const permissionDetails = { isMainFrame: true, requestingUrl: prompt.window.webContents.getURL() };
  sessions[0].permissions(prompt.window.webContents, 'fullscreen', (allowed: boolean) => assert.equal(allowed, false), permissionDetails);
  assert.equal(sessions[0].permissionCheck(prompt.window.webContents, 'fullscreen', 'theatrum://app', permissionDetails), false);
  assert.match(prompt.window.options.webPreferences.preload, /private-conversion-preload.cjs$/);
  assert.deepEqual([...invokeHandlers.keys()].sort(), ['private-conversion-state', 'private-conversion-submit']);
  assert.deepEqual((invokeHandlers.get('private-conversion-state')!(prompt.event) as import('../interfaces/private-conversion').PrivateConversionState).review, conversionReview);
  assert.equal((await sessions[0].handler(new Request('theatrum://app/unlock.js'))).status, 404);
  assert.equal((await sessions[0].handler(new Request('theatrum://app/conversion.js'))).status, 200);
  let release!: () => void;
  sessions[0].clearData = () => new Promise(resolve => { release = resolve; });
  let handedBack = false;
  void prompt.pending.then(() => { handedBack = true; });
  const submit = invokeHandlers.get('private-conversion-submit')!(prompt.event, prepared.password, false, true);
  await submit;
  await Promise.resolve(); await Promise.resolve();
  assert.equal(prompt.window.destroyed, true); assert.equal(prompt.retirements(), 1);
  assert.equal(pickerCalls, 1); assert.equal(handedBack, false); assert.equal(f.menu.releases, 0);
  release();
  assert.deepEqual(await prompt.pending, prepared);
  assert.equal(f.menu.releases, 1);
});

test('cancelling creation destroys its form immediately but drains a pending destination dialog', async t => {
  const f = fixture(t);
  let release!: (value: { canceled: boolean; filePaths: string[] }) => void;
  let selected = false;
  t.mock.method(dialog, 'showOpenDialog', () => { selected = true; return new Promise(resolve => { release = resolve; }); });
  t.mock.method(conversionDestination, 'privateConversionDestination', async () => { assert.fail('Retired pickers cannot choose a new destination.'); });
  const prompt = await conversionPrompt({ start: async (password, _missing, _progress, select) => {
    const directory = await select();
    return directory ? { directory, password } : undefined;
  } });
  const submit = invokeHandlers.get('private-conversion-submit')!(prompt.event, 'synthetic creation password', false, true);
  while (!selected) { await new Promise(resolve => setImmediate(resolve)); }
  let settled = false;
  void prompt.pending.then(() => { settled = true; });
  ipcMain.emit('private-conversion-cancel', prompt.event);
  assert.equal(prompt.window.destroyed, true); assert.equal(prompt.retirements(), 1);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(settled, false); assert.equal(f.menu.releases, 0);
  release({ canceled: false, filePaths: ['/synthetic/late-destination'] });
  await submit;
  assert.equal(await prompt.pending, undefined); assert.equal(f.menu.releases, 1);
});

test('ordinary copy failure retains a generic close-only form and refuses another submission', async t => {
  fixture(t);
  let starts = 0;
  const prompt = await conversionPrompt({ start: async () => { starts++; throw new Error('Sensitive synthetic path diagnostics'); } });
  const submit = invokeHandlers.get('private-conversion-submit')!;
  assert.equal(await submit(prompt.event, 'synthetic creation password', false, true), false);
  const state = invokeHandlers.get('private-conversion-state')!(prompt.event) as import('../interfaces/private-conversion').PrivateConversionState;
  assert.equal(state.phase, 'failed'); assert.equal(JSON.stringify(state).includes('Sensitive'), false);
  assert.equal(prompt.window.destroyed, false);
  assert.equal(await submit(prompt.event, 'synthetic creation password', false, true), false);
  assert.equal(starts, 1);
  ipcMain.emit('private-conversion-cancel', prompt.event);
  assert.equal(await prompt.pending, undefined);
});

test('failed creation browser cleanup never releases prepared credentials', async t => {
  fixture(t);
  const prompt = await conversionPrompt({ start: async () => ({ directory: '/synthetic/synthetic-created-hub', password: 'synthetic password' }) });
  const rejection = assert.rejects(prompt.pending, error => !isPrivateBrowserDisposedFailure(error));
  cleanupError = true;
  await invokeHandlers.get('private-conversion-submit')!(prompt.event, 'synthetic password', false, true);
  await rejection;
  assert.equal(prompt.window.destroyed, true);
});

test('private window destruction waits for original playback disposal before restoring native menu', async t => {
  const { create, menu } = fixture(t);
  let complete!: () => void; let disposalCalls = 0;
  const drain = new Promise<void>(resolve => { complete = resolve; });
  const dispose = PrivateSourcePlayback.prototype.dispose;
  t.mock.method(PrivateSourcePlayback.prototype, 'dispose', function(this: PrivateSourcePlayback) {
    disposalCalls++;
    const stopping = dispose.call(this);
    return Promise.all([stopping, drain]).then(() => undefined);
  });
  const browser = await create();
  const closed = browser.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(windows[0].destroyed, true); assert.ok(disposalCalls >= 1);
  assert.equal(menu.releases, 0); assert.equal(menu.active, true);
  complete(); await closed;
  assert.equal(menu.releases, 1); assert.equal(browser.status.cleanupFailed, false);
});

test('original playback disposal failure quarantines normal menu restoration', async t => {
  const { create, menu } = fixture(t);
  const dispose = PrivateSourcePlayback.prototype.dispose;
  t.mock.method(PrivateSourcePlayback.prototype, 'dispose', async function(this: PrivateSourcePlayback) {
    await dispose.call(this); throw new Error('Synthetic original drain failure');
  });
  const browser = await create(); await browser.close();
  assert.equal(menu.releases, 0); assert.equal(menu.quarantines, 1);
  assert.equal(browser.status.cleanupFailed, true);
});


test('fullscreen is limited to the current private gallery main frame and origin', async t => {
  const { create } = fixture(t); const browser = await create();
  const isolated = sessions[0]; const contents = windows[0].webContents;
  const details = { isMainFrame: true, requestingUrl: 'theatrum://app/index.html' };
  const request = (sender: unknown = contents, permission = 'fullscreen', info: unknown = details): boolean => {
    let allowed: boolean | undefined;
    isolated.permissions(sender, permission, (value: boolean) => { allowed = value; }, info);
    assert.equal(typeof allowed, 'boolean'); return allowed!;
  };
  const check = (sender: unknown = contents, permission = 'fullscreen', origin = 'theatrum://app', info: unknown = details): boolean =>
    isolated.permissionCheck(sender, permission, origin, info);
  assert.equal(request(), true); assert.equal(check(), true);
  for (const sender of [null, {}, new MockContents()]) { assert.equal(request(sender), false); assert.equal(check(sender), false); }
  for (const permission of ['media', 'display-capture', 'clipboard-read', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock',
    'openExternal', 'fileSystem', 'notifications', 'geolocation', 'unknown']) {
    assert.equal(request(contents, permission), false); assert.equal(check(contents, permission), false);
  }
  for (const info of [null, {}, { ...details, isMainFrame: false }, { ...details, requestingUrl: 'theatrum://app/index.html?x=1' },
    { ...details, requestingUrl: 'theatrum://other/index.html' }, { ...details, requestingUrl: 'https://example.invalid/' }]) {
    assert.equal(request(contents, 'fullscreen', info), false);
    assert.equal(check(contents, 'fullscreen', 'theatrum://app', info), false);
  }
  for (const origin of ['', 'null', 'theatrum://app/', 'theatrum://other', 'https://app']) {
    assert.equal(check(contents, 'fullscreen', origin), false);
  }
  contents.mainFrame.detached = true; assert.equal(request(), false); assert.equal(check(), false);
  contents.mainFrame.detached = false;
  contents.mainFrame.url = 'theatrum://app/other.html'; assert.equal(request(), false); assert.equal(check(), false);
  contents.mainFrame.url = details.requestingUrl;
  contents.url = 'theatrum://app/other.html'; assert.equal(request(), false); assert.equal(check(), false);
  contents.url = details.requestingUrl;
  await browser.close();
  assert.equal(request(), false); assert.equal(check(), false);
});

test('fullscreen is denied before gallery setup completes', async t => {
  const { create } = fixture(t);
  load = async () => {
    const contents = windows[0].webContents;
    sessions[0].permissions(contents, 'fullscreen', (allowed: boolean) => assert.equal(allowed, false),
      { isMainFrame: true, requestingUrl: contents.getURL() });
  };
  await create();
});

test('password prompts never receive fullscreen permission', async t => {
  fixture(t);
  const controller = new AbortController();
  const password = PrivateHubBrowser.requestPassword({ signal: controller.signal, isCurrent: () => true });
  while (!windows[0]?.webContents.url) { await new Promise(resolve => setImmediate(resolve)); }
  const contents = windows[0].webContents;
  const details = { isMainFrame: true, requestingUrl: contents.getURL() };
  sessions[0].permissions(contents, 'fullscreen', (allowed: boolean) => assert.equal(allowed, false), details);
  assert.equal(sessions[0].permissionCheck(contents, 'fullscreen', 'theatrum://app', details), false);
  controller.abort(); await password;
});


test('private import picker allows multiple files, excludes recents and drains on window close', async t => {
  const f = fixture(t);
  const temporary = path.resolve(__dirname, '../tmp'); await fs.mkdir(temporary, { recursive: true });
  const sourceRoot = await fs.mkdtemp(path.join(temporary, 'browser-import-'));
  t.after(() => fs.rm(sourceRoot, { recursive: true, force: true }));
  t.mock.method(f.hub, 'readCatalogue', async () => ({ images: [], inputDirs: { 0: { path: sourceRoot, watch: false } } }));
  const browser = await f.create(); const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const sources = await invokeHandlers.get('private-gallery-sources')!(event) as any;
  let finish!: () => void; let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.defaultPath, sourceRoot);
    assert.equal(options.securityScopedBookmarks, false);
    if (options.title === 'Allow source folder access') { return { canceled: false, filePaths: [sourceRoot] }; }
    assert.equal(options.title, 'Add videos to private hub');
    assert.deepEqual(options.properties, ['openFile', 'multiSelections', 'noResolveAliases', 'dontAddToRecent']);
    started(); await new Promise<void>(resolve => { finish = resolve; });
    return { canceled: false, filePaths: [path.join(sourceRoot, 'late.mp4')] };
  });
  const work = invokeHandlers.get('private-gallery-import-video')!(event, sources.items[0].id);
  await ready;
  let closed = false; const closing = browser.close().then(() => { closed = true; });
  assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
  await Promise.resolve(); assert.equal(closed, false); finish();
  assert.deepEqual(await work, { status: 'unavailable' }); await closing;
  assert.equal(browser.status.cleanupFailed, false);
});


test('add-source picker is owned, does not create directories or scan, and drains after closure', async t => {
  const f = fixture(t); const browser = await f.create(); const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  let finish!: () => void; let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Add source folder');
    assert.equal(options.buttonLabel, 'Add folder'); assert.equal(options.defaultPath, undefined);
    assert.match(options.message, /No videos will be scanned or added/);
    assert.match(options.message, /choose Add videos afterward/);
    assert.deepEqual(options.properties, ['openDirectory', 'noResolveAliases', 'dontAddToRecent']);
    assert.equal(options.securityScopedBookmarks, false);
    started(); await new Promise<void>(resolve => { finish = resolve; });
    return { canceled: false, filePaths: [path.resolve(__dirname, '../tmp/nonexistent-new-root')] };
  });
  const work = invokeHandlers.get('private-gallery-add-source')!(event); await ready;
  let closed = false; const closing = browser.close().then(() => { closed = true; });
  assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
  await Promise.resolve(); assert.equal(closed, false); finish();
  assert.deepEqual(await work, { status: 'unavailable' }); await closing;
  assert.equal(browser.status.cleanupFailed, false);
});


test('private import picker returns an owned copy of all selected files, including an oversized selection', async t => {
  const f = fixture(t);
  let choose: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['chooseImportVideo']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => {
    choose = options.chooseImportVideo;
    return register(options);
  });
  await f.create(); const window = windows[0];
  const sourceRoot = path.resolve(__dirname, '../tmp/synthetic-import-root');
  let filePaths: string[] = [];
  t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.defaultPath, sourceRoot);
    assert.equal(options.title, 'Add videos to private hub'); assert.equal(options.buttonLabel, 'Add videos');
    assert.match(options.message, /up to 100 videos/); assert.match(options.message, /Each video’s catalogue entry and generated previews will be encrypted/);
    assert.match(options.message, /Original videos stay in place/);
    assert.deepEqual(options.properties, ['openFile', 'multiSelections', 'noResolveAliases', 'dontAddToRecent']);
    assert.equal(options.securityScopedBookmarks, false);
    return { canceled: false, filePaths };
  });
  assert.ok(choose);
  for (const count of [1, 2, 100, 101]) {
    filePaths = Array.from({ length: count }, (_, index) => path.join(sourceRoot, `synthetic-${index}.mp4`));
    const selected = await choose(sourceRoot);
    assert.deepEqual(selected, filePaths); assert.notEqual(selected, filePaths);
    filePaths[0] = path.join(sourceRoot, 'changed.mp4');
    assert.equal(selected![0], path.join(sourceRoot, 'synthetic-0.mp4'));
  }
});

test('private import picker returns no files when empty or cancelled and rejects a result after authority revocation', async t => {
  const f = fixture(t);
  let choose: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['chooseImportVideo']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => {
    choose = options.chooseImportVideo;
    return register(options);
  });
  const controller = new AbortController();
  await f.create({ signal: controller.signal });
  const sourceRoot = path.resolve(__dirname, '../tmp/synthetic-import-root');
  const selected = path.join(sourceRoot, 'synthetic.mp4');
  let result = { canceled: false, filePaths: [] as string[] };
  t.mock.method(dialog, 'showOpenDialog', async () => result);
  assert.ok(choose);
  assert.equal(await choose(sourceRoot), undefined);
  result = { canceled: true, filePaths: [selected] };
  assert.equal(await choose(sourceRoot), undefined);
  let finish!: (value: typeof result) => void;
  t.mock.method(dialog, 'showOpenDialog', () => new Promise<typeof result>(resolve => { finish = resolve; }));
  const pending = choose(sourceRoot);
  controller.abort();
  finish({ canceled: false, filePaths: [selected] });
  await assert.rejects(pending);
});


test('source scan confirmation is count-only, owned by the private window and defaults to Cancel', async t => {
  const f = fixture(t);
  let confirm: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['confirmSourceScan']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => {
    confirm = options.confirmSourceScan; return register(options);
  });
  await f.create(); const window = windows[0]; let response = 1; let count = 1; let more = false;
  t.mock.method(dialog, 'showMessageBox', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Import discovered videos?');
    assert.equal(options.message, `Import ${count} discovered ${count === 1 ? 'video file' : 'video files'}?`);
    assert.match(options.detail, /contents will be checked during import/);
    assert.match(options.detail, /Catalogue entries and generated previews will be encrypted/);
    assert.match(options.detail, /Original videos stay in place/);
    assert.equal(options.detail.includes('first 100 new files'), more);
    assert.doesNotMatch(JSON.stringify(options), /root|filePaths|defaultPath|source-folder|secret|\/Users\//);
    assert.deepEqual(options.buttons, ['Import videos', 'Cancel']);
    assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1); assert.equal(options.noLink, true);
    return { response };
  });
  assert.ok(confirm); assert.equal(await confirm(count, more), false);
  response = 0; assert.equal(await confirm(count, more), true);
  count = 100; more = true; assert.equal(await confirm(count, more), true);
});

test('source scan confirmation rejects malformed counts before opening a dialog', async t => {
  const f = fixture(t);
  let confirm: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['confirmSourceScan']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => { confirm = options.confirmSourceScan; return register(options); });
  await f.create(); assert.ok(confirm);
  const prompt = t.mock.method(dialog, 'showMessageBox', async () => { assert.fail('Invalid counts cannot reach a native prompt'); });
  for (const count of [0, -1, 101, NaN, Infinity, 1.5]) { await assert.rejects(confirm(count, false)); }
  await assert.rejects(confirm(1, 'true' as unknown as boolean));
  assert.equal(prompt.mock.callCount(), 0);
});

test('source scan confirmation rejects a late approval after private authority revocation', async t => {
  const f = fixture(t);
  let confirm: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['confirmSourceScan']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => { confirm = options.confirmSourceScan; return register(options); });
  const controller = new AbortController(); await f.create({ signal: controller.signal }); assert.ok(confirm);
  let finish!: () => void;
  t.mock.method(dialog, 'showMessageBox', async () => { await new Promise<void>(resolve => { finish = resolve; }); return { response: 0 }; });
  const pending = confirm(1, false); controller.abort(); finish(); await assert.rejects(pending);
});

test('source scan owns and drains native confirmation after its private window closes', async t => {
  const f = fixture(t);
  const temporary = path.resolve(__dirname, '../tmp'); await fs.mkdir(temporary, { recursive: true });
  const root = await fs.mkdtemp(path.join(temporary, 'browser-scan-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'synthetic.mp4'), 'Synthetic candidate video');
  t.mock.method(f.hub, 'readCatalogue', async () => ({ images: [], inputDirs: { 0: { path: root, watch: false } } }));
  const browser = await f.create(); const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const sources = await invokeHandlers.get('private-gallery-sources')!(event) as any;
  t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Allow source folder access');
    return { canceled: false, filePaths: [root] };
  });
  let finish!: () => void; let start!: () => void;
  const ready = new Promise<void>(resolve => { start = resolve; });
  t.mock.method(dialog, 'showMessageBox', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Import discovered videos?');
    start(); await new Promise<void>(resolve => { finish = resolve; }); return { response: 0 };
  });
  const work = invokeHandlers.get('private-gallery-scan-source')!(event, sources.items[0].id); await ready;
  let closed = false; const closing = browser.close().then(() => { closed = true; });
  assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
  await Promise.resolve(); assert.equal(closed, false); finish();
  assert.deepEqual(await work, { status: 'unavailable' }); await closing;
  assert.equal(browser.status.cleanupFailed, false);
});

for (const metric of ['lastPlayed', 'timesPlayed'] as const) {
  test(`history reset ${metric} confirmation is count-only, scoped to the private window and defaults to Cancel`, async t => {
    const f = fixture(t);
    let confirm: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['confirmPlaybackHistoryReset']> | undefined;
    const register = galleryRequests.registerPrivateGalleryRequest;
    t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => { confirm = options.confirmPlaybackHistoryReset; return register(options); });
    await f.create(); const window = windows[0]; let response = 1; let count = 1;
    const label = metric === 'lastPlayed' ? 'Last played' : 'Times played';
    const retained = metric === 'lastPlayed' ? 'Times played' : 'Last played';
    t.mock.method(dialog, 'showMessageBox', async (owner: unknown, options: any) => {
      assert.equal(owner, window); assert.equal(options.title, `Reset ${label}?`);
      assert.equal(options.message, `Reset ${label} for ${count} ${count === 1 ? 'catalogue entry' : 'catalogue entries'}?`);
      assert.match(options.detail, /current encrypted catalogue/);
      assert.ok(options.detail.includes(`${retained} and the Record playback history setting will be kept`));
      assert.match(options.detail, /Encrypted recovery backups and separate copies can retain earlier values/);
      assert.doesNotMatch(JSON.stringify(options), /root|filePaths|defaultPath|source-folder|secret|\/Users\//);
      assert.deepEqual(options.buttons, [`Reset ${label}`, 'Cancel']);
      assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1); assert.equal(options.noLink, true);
      return { response };
    });
    assert.ok(confirm); assert.equal(await confirm(metric, count), false);
    response = 0; assert.equal(await confirm(metric, count), true);
    count = 100_000; assert.equal(await confirm(metric, count), true);
  });
}

test('history reset confirmation rejects malformed counts and metrics before opening a dialog', async t => {
  const f = fixture(t);
  let confirm: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['confirmPlaybackHistoryReset']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => { confirm = options.confirmPlaybackHistoryReset; return register(options); });
  await f.create(); assert.ok(confirm);
  const prompt = t.mock.method(dialog, 'showMessageBox', async () => { assert.fail('Invalid input cannot reach native confirmation'); });
  for (const count of [0, -1, 100_001, NaN, Infinity, 1.5]) { await assert.rejects(confirm('lastPlayed', count)); }
  for (const metric of ['all', '', undefined, {}, ['timesPlayed']]) { await assert.rejects(confirm(metric as any, 1)); }
  assert.equal(prompt.mock.callCount(), 0);
});

test('history reset confirmation rejects a late approval after private authority revocation', async t => {
  const f = fixture(t);
  let confirm: NonNullable<Parameters<typeof galleryRequests.registerPrivateGalleryRequest>[0]['confirmPlaybackHistoryReset']> | undefined;
  const register = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => { confirm = options.confirmPlaybackHistoryReset; return register(options); });
  const controller = new AbortController(); await f.create({ signal: controller.signal }); assert.ok(confirm);
  let finish!: () => void;
  t.mock.method(dialog, 'showMessageBox', async () => { await new Promise<void>(resolve => { finish = resolve; }); return { response: 0 }; });
  const pending = confirm('lastPlayed', 1); controller.abort(); finish(); await assert.rejects(pending);
});

test('history reset owns and drains native confirmation after its private window closes', async t => {
  const f = fixture(t); let writes = 0;
  t.mock.method(f.hub, 'resetPlaybackHistory', async (_generation, metric, current, confirm) => {
    assert.equal(metric, 'timesPlayed');
    const approved = await confirm(3);
    if (!current() || !approved) { return { status: 'cancelled' }; }
    writes++; return { status: 'reset', count: 3 };
  });
  const browser = await f.create(); const window = windows[0];
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  let finish!: () => void; let start!: () => void;
  const ready = new Promise<void>(resolve => { start = resolve; });
  t.mock.method(dialog, 'showMessageBox', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Reset Times played?');
    start(); await new Promise<void>(resolve => { finish = resolve; }); return { response: 0 };
  });
  const work = invokeHandlers.get('private-gallery-reset-playback-history')!(event, 'timesPlayed'); await ready;
  let closed = false; const closing = browser.close().then(() => { closed = true; });
  assert.equal(window.destroyed, true); assert.equal(invokeHandlers.size, 0);
  await Promise.resolve(); assert.equal(closed, false); finish();
  assert.deepEqual(await work, { status: 'unavailable' }); await closing;
  assert.equal(writes, 0); assert.equal(closed, true); assert.equal(browser.status.cleanupFailed, false);
});

test('thumbnail picker is window-owned, limited to JPEG and PNG and does not create a recent item or folder grant', async t => {
  const f = fixture(t);
  let requestOptions!: import('./private-gallery-request').PrivateGalleryRequestOptions;
  const realRegister = galleryRequests.registerPrivateGalleryRequest;
  t.mock.method(galleryRequests, 'registerPrivateGalleryRequest', options => {
    requestOptions = options; return realRegister(options);
  });
  const browser = await f.create(); const window = windows[0];
  t.mock.method(dialog, 'showOpenDialog', async (owner: unknown, options: any) => {
    assert.equal(owner, window); assert.equal(options.title, 'Choose video thumbnail');
    assert.deepEqual(options.filters, [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }]);
    assert.deepEqual(options.properties, ['openFile', 'noResolveAliases', 'dontAddToRecent']);
    assert.equal(options.securityScopedBookmarks, false); assert.equal(options.defaultPath, undefined);
    return { canceled: false, filePaths: ['/synthetic/chosen.png'] };
  });
  assert.equal(await requestOptions.chooseCustomThumbnail!(), '/synthetic/chosen.png');
  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: false, filePaths: ['/synthetic/one.jpg', '/synthetic/two.jpg'] }));
  assert.equal(await requestOptions.chooseCustomThumbnail!(), undefined);
  t.mock.method(dialog, 'showOpenDialog', async () => ({ canceled: true, filePaths: ['/synthetic/chosen.png'] }));
  assert.equal(await requestOptions.chooseCustomThumbnail!(), undefined);
  await browser.close();
  await assert.rejects(requestOptions.chooseCustomThumbnail!());
});


test('interrupted password confirmation is native, Cancel by default, and holds browser drainage after close', async t => {
  const f = fixture(t); let finish!: (value: { response: number }) => void; let shown!: () => void;
  const visible = new Promise<void>(resolve => { shown = resolve; });
  let accepted: boolean | undefined;
  t.mock.method(f.hub, 'resumePasswordChange', async (_generation: number, _value: unknown, _current: () => boolean, confirm: () => Promise<boolean>) => {
    try { accepted = await confirm(); } catch { accepted = false; }
    return accepted ? 'changed' : 'cancelled';
  });
  t.mock.method(dialog, 'showMessageBox', (owner: unknown, options: any) => {
    assert.equal(owner, windows[0]); assert.equal(options.title, 'Finish interrupted password change?');
    assert.deepEqual(options.buttons, ['Finish password change', 'Cancel']);
    assert.equal(options.defaultId, 1); assert.equal(options.cancelId, 1);
    assert.match(options.detail, /new password will become active/); assert.match(options.detail, /will lock/);
    shown(); return new Promise(resolve => { finish = resolve; });
  });
  const browser = await f.create(); const contents = windows[0].webContents;
  const work = invokeHandlers.get('private-credentials-resume-password-change')!(
    { sender: contents, senderFrame: contents.mainFrame }, { currentPassword: 'old synthetic', newPassword: 'new synthetic' });
  await visible;
  let drained = false; const closing = browser.close().then(() => { drained = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false); assert.equal(f.menu.active, true); assert.equal(invokeHandlers.size, 0);
  finish({ response: 0 }); assert.deepEqual(await work, { status: 'unavailable' });
  await closing; assert.equal(accepted, false); assert.equal(f.menu.active, false);
});

async function recoveryPrompt(t: TestContext, options: Partial<import('./private-hub-browser').PrivateCatalogueRecoveryPromptOptions> = {},
  onStart?: () => void) {
  let started!: () => void; let finish!: (value: { response: number }) => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const controller = new AbortController();
  let nativeOptions: any;
  t.mock.method(dialog, 'showMessageBox', (owner: unknown, value: unknown) => {
    assert.equal(owner, windows[0]); nativeOptions = value;
    const pending = new Promise<{ response: number }>(resolve => { finish = resolve; });
    onStart?.(); started(); return pending;
  });
  const pending = PrivateHubBrowser.requestCatalogueRecovery({ review: { videoCount: 3 }, signal: controller.signal,
    isCurrent: () => true, ...options });
  await Promise.race([ready, pending.then(() => { throw new Error('Recovery prompt did not open'); })]);
  return { pending, controller, finish, nativeOptions, window: windows[0], isolated: sessions[0] };
}

test('catalogue recovery has an owned no-script no-preload capsule and no IPC/media authority', async t => {
  const f = fixture(t); const prompt = await recoveryPrompt(t);
  assert.equal(f.menu.callbacks.kind, 'recovery'); assert.equal(invokeHandlers.size, 0);
  const preferences = prompt.window.options.webPreferences;
  assert.equal(preferences.javascript, false); assert.equal(Object.hasOwn(preferences, 'preload'), false);
  assert.deepEqual(prompt.isolated.preloads, []);
  assert.equal(prompt.isolated.storagePath, null); assert.equal(prompt.isolated.offline, true);
  assert.equal(prompt.nativeOptions.title, 'Restore catalogue backup?');
  assert.deepEqual(prompt.nativeOptions.buttons, ['Restore catalogue', 'Cancel']);
  assert.equal(prompt.nativeOptions.defaultId, 1); assert.equal(prompt.nativeOptions.cancelId, 1);
  assert.equal(prompt.nativeOptions.signal instanceof AbortSignal, true);
  assert.match(prompt.nativeOptions.detail, /3 videos/);
  assert.match(prompt.nativeOptions.detail, /Previews and protection settings will stay current/);
  assert.match(prompt.nativeOptions.detail, /preserved as encrypted recovery evidence/);
  for (const route of ['index.html', 'recovery.css']) {
    const response = await prompt.isolated.handler(new Request('theatrum://app/' + route));
    assert.equal(response.status, 200); assert.match(response.headers.get('Content-Security-Policy'), /script-src 'none'/);
  }
  for (const route of ['gallery.js', 'unlock.js', 'media/thumbnails/video.jpg', 'original/id/video.mp4']) {
    assert.equal((await prompt.isolated.handler(new Request('theatrum://app/' + route))).status, 404);
  }
  for (const permission of ['fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'media']) {
    prompt.isolated.permissions(prompt.window.webContents, permission, (allowed: boolean) => assert.equal(allowed, false),
      { isMainFrame: true, requestingUrl: 'theatrum://app/index.html' });
  }
  f.menu.callbacks.onPaste(); f.menu.callbacks.onSelectAll();
  assert.equal(prompt.window.webContents.pastes, 0); assert.equal(prompt.window.webContents.selections, 0);
  prompt.finish({ response: 0 }); assert.equal(await prompt.pending, true);
  assert.equal(prompt.window.destroyed, true); assert.equal(f.menu.releases, 1);
  assert.deepEqual(prompt.isolated.cleanups.sort(), ['auth', 'cache', 'code', 'connections', 'data', 'dns']);
});

for (const reason of ['abort', 'close', 'menu', 'suspend', 'stale', 'renderer'] as const) {
  test(`catalogue recovery ${reason} refuses late approval and keeps admission until native dialog drains`, async t => {
    const f = fixture(t); let current = true;
    const prompt = await recoveryPrompt(t, { isCurrent: () => current });
    let returned = false; void prompt.pending.then(() => { returned = true; });
    if (reason === 'abort') { prompt.controller.abort(); }
    else if (reason === 'close') { prompt.window.emit('close', { preventDefault() {} }); }
    else if (reason === 'menu') { f.menu.callbacks.onClose(); }
    else if (reason === 'suspend') { powerMonitor.emit('suspend'); }
    else if (reason === 'renderer') { prompt.window.webContents.emit('render-process-gone'); }
    else {
      current = false;
      assert.equal((await prompt.isolated.handler(new Request('theatrum://app/index.html'))).status, 404);
    }
    assert.equal(prompt.window.destroyed, true); assert.equal(prompt.nativeOptions.signal.aborted, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(returned, false); assert.equal(f.menu.releases, 0);
    await assert.rejects(PrivateHubBrowser.requestCatalogueRecovery({ review: { videoCount: 0 },
      signal: new AbortController().signal, isCurrent: () => true }), error => !isPrivateBrowserDisposedFailure(error));
    prompt.finish({ response: 0 }); assert.equal(await prompt.pending, false);
    assert.equal(f.menu.releases, 1);
  });
}

test('synchronous native adapter revocation cannot escape the reserved dialog drain', async t => {
  const f = fixture(t); const controller = new AbortController();
  const prompt = await recoveryPrompt(t, { signal: controller.signal }, () => controller.abort());
  assert.equal(prompt.window.destroyed, true);
  await new Promise(resolve => setImmediate(resolve)); assert.equal(f.menu.releases, 0);
  prompt.finish({ response: 0 }); assert.equal(await prompt.pending, false); assert.equal(f.menu.releases, 1);
});

test('successful native approval waits for caches and remains revocable during cleanup', async t => {
  const f = fixture(t); const prompt = await recoveryPrompt(t);
  let finish!: () => void; prompt.isolated.clearData = () => new Promise<void>(resolve => { finish = resolve; });
  prompt.finish({ response: 0 });
  while (!finish) { await new Promise(resolve => setImmediate(resolve)); }
  assert.equal(prompt.window.destroyed, true); assert.equal(f.menu.releases, 0);
  prompt.controller.abort(); finish(); assert.equal(await prompt.pending, false); assert.equal(f.menu.releases, 1);
});

for (const failure of ['cache', 'menu', 'destroy'] as const) {
  test(`catalogue recovery ${failure} cleanup failure never authorizes or reports proven disposal`, async t => {
    const f = fixture(t); const prompt = await recoveryPrompt(t);
    const originalDestroy = prompt.window.destroy;
    if (failure === 'cache') { cleanupError = true; }
    if (failure === 'menu') { f.menu.releaseError = true; }
    if (failure === 'destroy') { prompt.window.destroy = () => { throw new Error('Synthetic destroy failure'); }; }
    prompt.finish({ response: 0 });
    await assert.rejects(prompt.pending, error => !isPrivateBrowserDisposedFailure(error));
    assert.equal(f.menu.releases, 0);
    if (failure === 'destroy') { prompt.window.destroy = originalDestroy; prompt.window.destroy(); }
  });
}

test('native recovery failure is sanitized and marked disposed only after clean retirement', async t => {
  const f = fixture(t);
  t.mock.method(dialog, 'showMessageBox', async () => { throw new Error('Synthetic private native details'); });
  await assert.rejects(PrivateHubBrowser.requestCatalogueRecovery({ review: { videoCount: 0 },
    signal: new AbortController().signal, isCurrent: () => true }), error => {
    assert.equal((error as Error).message, 'The private browser is unavailable.'); return isPrivateBrowserDisposedFailure(error);
  });
  assert.equal(windows[0].destroyed, true); assert.equal(f.menu.releases, 1);
});

test('invalid recovery reviews fail before any native ownership and large valid counts remain bounded', async t => {
  fixture(t);
  for (const review of [null, {}, { videoCount: -1 }, { videoCount: 1.5 }, { videoCount: Infinity },
    { videoCount: Number.MAX_SAFE_INTEGER + 1 }, { videoCount: '3' }, { videoCount: 3, path: 'not-allowed' }]) {
    await assert.rejects(PrivateHubBrowser.requestCatalogueRecovery({ review: review as any,
      signal: new AbortController().signal, isCurrent: () => true }), isPrivateBrowserDisposedFailure);
    assert.equal(windows.length, 0); assert.equal(sessions.length, 0);
  }
  const prompt = await recoveryPrompt(t, { review: { videoCount: Number.MAX_SAFE_INTEGER } });
  assert.match(prompt.nativeOptions.detail, /9007199254740991 videos/);
  prompt.finish({ response: 1 }); assert.equal(await prompt.pending, false);
});

for (const lifecycle of ['standalone', 'external'] as const) {
  test(`recovery aborted during initial navigation drains without displaying a native dialog (${lifecycle})`, async t => {
    const f = fixture(t); const controller = new AbortController();
    let finish!: () => void; let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    load = () => { started(); return new Promise<void>(resolve => { finish = resolve; }); };
    t.mock.method(dialog, 'showMessageBox', () => { throw new Error('Revoked initialization must never prompt'); });
    const pending = PrivateHubBrowser.requestCatalogueRecovery({ review: { videoCount: 3 }, signal: controller.signal,
      isCurrent: () => true, lifecycle });
    await ready; controller.abort(); assert.equal(windows[0].destroyed, true);
    finish(); assert.equal(await pending, false); assert.equal(f.menu.releases, 1);
  });
}

test('recovery native Cancel and hidden native acceptance both retire without gallery registration', async t => {
  const f = fixture(t); const prompt = await recoveryPrompt(t, { visible: false, review: { videoCount: 1 } });
  assert.equal(prompt.window.shown, false); assert.match(prompt.nativeOptions.detail, /contains 1 video\./);
  prompt.finish({ response: 1 }); assert.equal(await prompt.pending, false); assert.equal(f.menu.releases, 1);
});
