import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import type { CatalogueSaveResult } from '../interfaces/catalogue-session';
import { NewImageElement, type FinalObject } from '../interfaces/final-object.interface';
import {
  addCatalogueMediaLocationAuthority,
  buildCatalogueMediaLocationAuthority,
} from './catalogue-media-authority';
import { readVhaFileWithBackup } from './vha-file-persistence';
import { systemPrivacy } from './system-privacy';

type IpcListener = (event: any, ...args: any[]) => void;
const clipboardStub = { writeText: async (_text: string): Promise<void> => undefined };

/**
 * `main-ipc.ts` imports Electron at module load time. The production close
 * handler itself only needs a very small part of that API in this scenario,
 * so intercept the import long enough to load the real handler under Node.
 */
function loadMainIpcWithElectronStub(): {
  GLOBALS: any;
  setUpIpcMessages: (...args: any[]) => void;
} {
  const NodeModule = require('node:module');
  const originalLoad = NodeModule._load;
  const image = {
    isEmpty: () => false,
    resize() {
      return this;
    },
    toPNG: () => Buffer.alloc(0),
  };
  const electronStub = {
    app: {},
    clipboard: clipboardStub,
    BrowserWindow: {
      getFocusedWindow: () => undefined,
    },
    dialog: {
      showMessageBox: async () => ({ response: 0 }),
    },
    nativeImage: {
      createFromBuffer: () => image,
      createFromPath: () => image,
    },
    powerSaveBlocker: {
      start: () => 1,
      stop: () => undefined,
    },
    shell: {},
  };

  try {
    NodeModule._load = function loadWithElectronStub(request: string, ...args: any[]) {
      if (request === 'electron') {
        return electronStub;
      }
      return originalLoad.call(this, request, ...args);
    };
    const { GLOBALS } = require('./main-globals.ts');
    const { setUpIpcMessages } = require('./main-ipc.ts');
    return { GLOBALS, setUpIpcMessages };
  } finally {
    NodeModule._load = originalLoad;
  }
}

test('clipboard writes require a trusted caller and acknowledge only completed native writes', async t => {
  const { setUpIpcMessages } = loadMainIpcWithElectronStub();
  const trusted = {};
  const channel = 'write-clipboard-text';
  let write: (event: object, text: unknown) => Promise<boolean>;
  setUpIpcMessages({
    handle(name, handler) { if (name === channel) { write = handler; } },
    on(name) { assert.notEqual(name, channel); },
  }, undefined, '', {}, event => event === trusted);
  assert.ok(write);

  let complete: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const native = t.mock.method(clipboardStub, 'writeText', async (text: string) => {
    if (text === 'failed') { throw new Error('private native details'); }
    await pending;
  });
  const warnings = t.mock.method(console, 'warn', () => undefined);
  const errors = t.mock.method(console, 'error', () => undefined);
  assert.throws(() => write({}, 'unauthorized'), /active application window/);
  assert.equal(await write(trusted, null), false);
  assert.equal(await write(trusted, 'x'.repeat(1024 * 1024 + 1)), false);
  assert.equal(native.mock.callCount(), 0);

  let acknowledged = false;
  const result = write(trusted, 'hash').then(ok => { acknowledged = true; return ok; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(acknowledged, false);
  assert.deepEqual(native.mock.calls[0].arguments, ['hash']);
  complete();
  assert.equal(await result, true);
  assert.equal(await write(trusted, 'failed'), false);
  assert.equal(warnings.mock.callCount(), 1); // Only the rejected sender is logged.
  assert.equal(errors.mock.callCount(), 0);
});

test('close-window saves settings and closes before a catalogue has committed', async () => {
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'theatrum-no-catalogue-close-'));
  const staleCataloguePath = path.join(temporaryDirectory, 'Legacy Read Only.vha2');
  const originalCatalogue = '{"legacy":"unchanged"}\n';
  fs.writeFileSync(staleCataloguePath, originalCatalogue);

  const { GLOBALS, setUpIpcMessages } = loadMainIpcWithElectronStub();
  const previousGlobals = {
    authorizedCatalogueMediaLocations: GLOBALS.authorizedCatalogueMediaLocations,
    authorizedCataloguePaths: GLOBALS.authorizedCataloguePaths,
    catalogueAccessMode: GLOBALS.catalogueAccessMode,
    cataloguePersistenceActive: GLOBALS.cataloguePersistenceActive,
    catalogueSessionGeneration: GLOBALS.catalogueSessionGeneration,
    catalogueTransitionActive: GLOBALS.catalogueTransitionActive,
    currentlyOpenVhaFile: GLOBALS.currentlyOpenVhaFile,
    preferredVideoPlayer: GLOBALS.preferredVideoPlayer,
    preferredVideoPlayerArguments: GLOBALS.preferredVideoPlayerArguments,
    readyToQuit: GLOBALS.readyToQuit,
    requestCatalogueOpenDispatch: GLOBALS.requestCatalogueOpenDispatch,
    settingsPath: GLOBALS.settingsPath,
    winRef: GLOBALS.winRef,
  };

  try {
    const listeners = new Map<string, IpcListener>();
    const ipc = {
      handle: () => undefined,
      on: (channel: string, listener: IpcListener): void => {
        listeners.set(channel, listener);
      },
    };
    let closeCalls = 0;
    let resolveClosed: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });
    const windowStub = {
      close: (): void => {
        closeCalls += 1;
        resolveClosed();
      },
      isDestroyed: () => false,
      webContents: { id: 1 },
    };

    Object.assign(GLOBALS, {
      authorizedCatalogueMediaLocations: new Set<string>(),
      authorizedCataloguePaths: new Set<string>([staleCataloguePath]),
      catalogueAccessMode: 'read-write',
      cataloguePersistenceActive: false,
      catalogueSessionGeneration: 0,
      catalogueTransitionActive: false,
      currentlyOpenVhaFile: '',
      preferredVideoPlayer: '',
      preferredVideoPlayerArguments: '',
      readyToQuit: false,
      requestCatalogueOpenDispatch: undefined,
      settingsPath: temporaryDirectory,
      winRef: windowStub,
    });

    setUpIpcMessages(ipc, windowStub, temporaryDirectory, {}, () => true);
    const closeWindow = listeners.get('close-window');
    assert.ok(closeWindow, 'The close-window IPC handler was not registered.');

    const rendererMessages: any[][] = [];
    const event = {
      sender: {
        id: 1,
        isDestroyed: () => false,
        send: (...args: any[]): void => {
          rendererMessages.push(args);
        },
      },
    };
    const settings = {
      appState: {
        currentVhaFile: staleCataloguePath,
        preferredVideoPlayer: '',
        videoPlayerArgs: '',
      },
      shortcuts: new Map(),
      vhaFileHistory: [{
        hubName: 'Legacy Read Only',
        vhaFilePath: staleCataloguePath,
      }],
    };

    closeWindow(event, settings, null);

    let timeout: ReturnType<typeof setTimeout>;
    try {
      await Promise.race([
        closed,
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => reject(new Error('The window did not close.')), 2_000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
    await new Promise<void>((resolve) => setImmediate(resolve));

    const savedSettings = JSON.parse(
      fs.readFileSync(path.join(temporaryDirectory, 'settings.json'), 'utf8'),
    );
    assert.equal(savedSettings.appState.currentVhaFile, '');
    assert.equal(closeCalls, 1);
    assert.equal(GLOBALS.readyToQuit, true);
    assert.equal(GLOBALS.cataloguePersistenceActive, false);
    assert.deepEqual(rendererMessages, []);
    assert.equal(fs.readFileSync(staleCataloguePath, 'utf8'), originalCatalogue);
  } finally {
    Object.assign(GLOBALS, previousGlobals);
    fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test('a manual save preserves incoming scanner authority and close persists the newer snapshot', {
  timeout: 5_000,
}, async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theatrum-save-and-close-'));
  t.after(() => fs.rmSync(directory, { force: true, recursive: true }));
  const { GLOBALS, setUpIpcMessages } = loadMainIpcWithElectronStub();
  const previousGlobals = { ...GLOBALS };
  t.after(() => { Object.assign(GLOBALS, previousGlobals); });

  const cataloguePath = path.join(directory, 'Synthetic.scaena');
  const first = { ...NewImageElement(), fileName: 'a.mp4', cleanName: 'a', hash: 'first' };
  const incoming = { ...NewImageElement(), fileName: 'b.mp4', cleanName: 'b', hash: 'second' };
  const original: FinalObject = {
    addTags: [],
    hubName: 'Synthetic',
    images: [first],
    inputDirs: { 0: { path: directory, watch: false } },
    numOfFolders: 0,
    removeTags: [],
    screenshotSettings: GLOBALS.screenshotSettings,
    version: 3,
  };
  fs.writeFileSync(cataloguePath, JSON.stringify(original));
  const edited = { ...first, notes: 'First edit' };
  const manual = { ...original, images: [edited] };
  const latest = { ...original, images: [{ ...edited, notes: 'Later edit' }, incoming] };

  let resolveClosed: () => void;
  const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });
  const messages: string[] = [];
  let closeRejected: () => void;
  const rejected = new Promise<void>((resolve) => { closeRejected = resolve; });
  const sender = {
    id: 1,
    isDestroyed: () => false,
    send: (channel: string) => {
      messages.push(channel);
      if (channel === 'close-window-save-failed') { closeRejected(); }
    },
  };
  const event = { sender };
  const windowStub = { close: resolveClosed, isDestroyed: () => false, webContents: sender };
  Object.assign(GLOBALS, {
    authorizedCatalogueImageHashes: new Set([first.hash]),
    authorizedCatalogueMediaLocations: buildCatalogueMediaLocationAuthority(original.images),
    authorizedCataloguePaths: new Set([cataloguePath]),
    catalogueAccessMode: 'read-write',
    catalogueDeliveryRevision: 1,
    cataloguePersistenceActive: false,
    catalogueSessionGeneration: 1,
    catalogueTransitionActive: false,
    currentlyOpenVhaFile: cataloguePath,
    hubName: original.hubName,
    readyToQuit: false,
    requestCatalogueOpenDispatch: undefined,
    selectedSourceFolders: original.inputDirs,
    settingsPath: directory,
    winRef: windowStub,
  });

  const listeners = new Map<string, IpcListener>();
  const handlers = new Map<string, (...args: unknown[]) => Promise<CatalogueSaveResult>>();
  setUpIpcMessages({
    handle: (channel, handler) => handlers.set(channel, handler),
    on: (channel, listener) => listeners.set(channel, listener),
  }, windowStub, directory, {});
  const save = handlers.get('save-current-vha-file');
  const close = listeners.get('close-window');
  assert.ok(save);
  assert.ok(close);
  const settings = () => ({ appState: { currentVhaFile: cataloguePath }, shortcuts: new Map() });

  GLOBALS.catalogueAccessMode = 'read-only';
  assert.equal((await save(event, manual, 1)).status, 'read-only');
  GLOBALS.catalogueAccessMode = 'read-write';
  GLOBALS.catalogueTransitionActive = true;
  assert.equal((await save(event, manual, 1)).status, 'busy');
  GLOBALS.catalogueTransitionActive = false;

  // The real writer queues the disk operation. Deliver a scan synchronously after
  // the handler captured its baseline, before any queued file operation can run.
  const pending = save(event, manual, 1);
  assert.equal(GLOBALS.cataloguePersistenceActive, true);
  addCatalogueMediaLocationAuthority(GLOBALS.authorizedCatalogueMediaLocations, incoming);
  GLOBALS.authorizedCatalogueImageHashes.add(incoming.hash);
  GLOBALS.catalogueDeliveryRevision++;
  assert.equal((await save(event, latest, 2)).status, 'busy');
  assert.deepEqual(await pending, { status: 'saved' });
  assert.equal(GLOBALS.cataloguePersistenceActive, false);
  assert.deepEqual(GLOBALS.authorizedCatalogueMediaLocations, buildCatalogueMediaLocationAuthority(latest.images));
  assert.deepEqual(GLOBALS.authorizedCatalogueImageHashes, new Set([first.hash, incoming.hash]));

  const saved = await readVhaFileWithBackup(cataloguePath);
  assert.equal(saved.source, 'primary');
  assert.deepEqual(saved.finalObject.images.map(item => item.notes), ['First edit']);
  const unauthorized = { ...latest, images: [{ ...incoming, hash: 'unknown' }] };
  assert.equal((await save(event, unauthorized, 2)).status, 'error');
  assert.equal(GLOBALS.cataloguePersistenceActive, false);
  // Even a clean close must stay open if a scanner delivery races the
  // asynchronous settings write. A retry can include the latest document.
  messages.length = 0;
  close(event, settings(), null, 2);
  GLOBALS.catalogueDeliveryRevision++;
  await rejected;
  assert.deepEqual(messages, ['close-window-save-failed']);
  assert.equal(GLOBALS.readyToQuit, false);
  assert.equal(GLOBALS.cataloguePersistenceActive, false);

  for (const revision of [1, undefined]) {
    assert.equal((await save(event, original, revision)).status, 'busy');
    messages.length = 0;
    close(event, settings(), null, revision);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(messages, ['close-window-save-failed']);
    assert.equal(GLOBALS.readyToQuit, false);
    assert.equal(GLOBALS.cataloguePersistenceActive, false);
  }
  assert.equal(fs.readFileSync(cataloguePath, 'utf8'), saved.raw);

  messages.length = 0;
  close(event, settings(), latest, 3);
  await closed;
  assert.deepEqual(messages, []);
  assert.equal(GLOBALS.readyToQuit, true);
  assert.equal(GLOBALS.cataloguePersistenceActive, false);
  const reopened = await readVhaFileWithBackup(cataloguePath);
  assert.equal(reopened.source, 'primary');
  assert.deepEqual(reopened.finalObject.images.map(item => [item.hash, item.notes]), [
    [first.hash, 'Later edit'],
    [incoming.hash, undefined],
  ]);
  assert.equal(fs.readFileSync(cataloguePath + '.bak', 'utf8'), saved.raw);
});

test('privacy IPC accepts only the trusted window and a failed opt-out warns before exit', async t => {
  const { GLOBALS, setUpIpcMessages } = loadMainIpcWithElectronStub();
  const previous = { ...GLOBALS };
  t.after(() => Object.assign(GLOBALS, previous));
  const read = t.mock.method(systemPrivacy, 'read', async () => ({
    systemRecentDocuments: false, systemThumbnailFallback: false, unsaved: 'systemThumbnailFallback' as const,
  }));
  const update = t.mock.method(systemPrivacy, 'update', async () => null);
  const messages: string[] = [];
  const event = { sender: { id: 1, isDestroyed: () => false, send: (name: string) => messages.push(name) } };
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let close: IpcListener;
  setUpIpcMessages({
    on(name, listener) { if (name === 'close-window') { close = listener; } },
    handle(name, handler) { handlers.set(name, handler); },
  }, undefined, '', {}, sender => sender === event);
  const get = handlers.get('get-system-privacy');
  const set = handlers.get('set-system-privacy');
  assert.ok(get && set && close);
  GLOBALS.readyToQuit = false;
  GLOBALS.currentlyOpenVhaFile = '';
  GLOBALS.cataloguePersistenceActive = false;
  GLOBALS.catalogueTransitionActive = false;
  GLOBALS.winRef = null;
  GLOBALS.angularApp = { sender: event.sender };
  assert.throws(() => get({}), /active application window/);
  assert.throws(() => set({}, 'systemRecentDocuments', true), /active application window/);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
  await get(event);
  await set(event, 'systemRecentDocuments', true);
  assert.deepEqual(update.mock.calls[0].arguments, ['systemRecentDocuments', true]);
  close(event, {}, null, 0);
  assert.equal(await set(event, 'systemRecentDocuments', true), null);
  assert.equal(update.mock.callCount(), 1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(messages, ['close-window-cancelled']);
  assert.equal(GLOBALS.readyToQuit, false);
  assert.equal(GLOBALS.cataloguePersistenceActive, false);
});
