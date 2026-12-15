import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as ts from 'typescript';

import {
  isRendererInvokeResult,
  type MainToRendererArgs,
  type MainToRendererChannel,
  type TheatrumElectronBridge,
} from '../interfaces/electron-bridge.ts';
import { NewImageElement, type FinalObject } from '../interfaces/final-object.interface.ts';
import { ElectronService } from '../src/app/providers/electron.service';
import { createTheatrumBridge, type PreloadBridgeDependencies } from '../interfaces/preload-bridge.ts';

type EventListeners = {
  [C in MainToRendererChannel]?: (event: unknown, ...args: MainToRendererArgs[C]) => void;
};

function createDependencies() {
  const sent: [string, unknown[]][] = [];
  const invoked: [string, unknown[]][] = [];
  const listeners: EventListeners = {};
  const removed: [MainToRendererChannel, EventListeners[MainToRendererChannel]][] = [];
  const zoomFactors: number[] = [];

  return {
    dependencies: {
      ipcRenderer: {
        invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
          invoked.push([channel, args]);
          return channel === 'write-clipboard-text' ? true : { channel };
        },
        on<C extends MainToRendererChannel>(channel: C, listener: EventListeners[C]): void {
          listeners[channel] = listener;
        },
        removeListener<C extends MainToRendererChannel>(channel: C, listener: EventListeners[C]): void {
          removed.push([channel, listener]);
          if (listeners[channel] === listener) {
            delete listeners[channel];
          }
        },
        send: (channel: string, ...args: unknown[]): void => { sent.push([channel, args]); },
      },
      platform: 'darwin',
      webFrame: {
        clearCache: (): void => undefined,
        setZoomFactor: (factor: number): void => { zoomFactors.push(factor); },
      },
      webUtils: { getPathForFile: (): string => '/workspace/chosen-file.jpg' },
    },
    invoked,
    listeners,
    removed,
    sent,
    zoomFactors,
  };
}

test('preload exposes only allowlisted IPC channels and hides Electron event objects', async () => {
  for (const createBridge of [createTheatrumBridge, loadSandboxedPreload]) {
    const fixture = createDependencies();
    const bridge = createBridge(fixture.dependencies);
    const received: unknown[][] = [];

    bridge.ipc.send('rescan-source-folder-scope', 3, 'folder', false);
    assert.deepEqual(fixture.sent, [['rescan-source-folder-scope', [3, 'folder', false]]]);
    assert.deepEqual(await bridge.ipc.invoke('set-system-privacy', 'systemRecentDocuments', false), {
      channel: 'set-system-privacy',
    });
    assert.deepEqual(fixture.invoked, [['set-system-privacy', ['systemRecentDocuments', false]]]);

    const dispose = bridge.ipc.on('folder-scan-cancelled', (...args) => received.push(args));
    const listener = fixture.listeners['folder-scan-cancelled'];
    listener({ privilegedEvent: true }, 3, '/media', 'folder');
    assert.deepEqual(received, [[3, '/media', 'folder']]);
    dispose();
    assert.deepEqual(fixture.removed, [['folder-scan-cancelled', listener]]);
    assert.equal(fixture.listeners['folder-scan-cancelled'], undefined);

    // @ts-expect-error Invalid channels must also be blocked for untyped callers.
    assert.throws(() => bridge.ipc.send('not-an-ipc-channel'), /Blocked renderer IPC channel/);
    // @ts-expect-error Invalid event channels cannot subscribe to Electron.
    assert.throws(() => bridge.ipc.on('not-an-ipc-channel', () => undefined), /Blocked renderer IPC channel/);
    // @ts-expect-error Invalid invoke channels cannot call main-process handlers.
    assert.throws(() => bridge.ipc.invoke('not-an-ipc-channel'), /Blocked renderer IPC channel/);
  }
});

// The production preload must run with only Electron available to require().
function loadSandboxedPreload(dependencies: PreloadBridgeDependencies): TheatrumElectronBridge {
  const source = readFileSync(join(__dirname, '..', 'preload.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  let exposed: TheatrumElectronBridge;
  const contextBridge = {
    exposeInMainWorld(name: string, bridge: TheatrumElectronBridge): void {
      assert.equal(name, 'theatrum');
      exposed = bridge;
    },
  };
  runInNewContext(outputText, {
    exports: {},
    process: { platform: dependencies.platform },
    require(name: string) {
      assert.equal(name, 'electron');
      return { ...dependencies, contextBridge };
    },
  });
  return exposed;
}

test('only the bounded clipboard API can request writes and only true confirms success', async () => {
  for (const createBridge of [createTheatrumBridge, loadSandboxedPreload]) {
    const fixture = createDependencies();
    const bridge = createBridge(fixture.dependencies);
    const channel = 'write-clipboard-text';
    // @ts-expect-error The clipboard channel is private to the preload.
    assert.throws(() => bridge.ipc.send(channel, 'text'), /Blocked renderer IPC channel/);
    // @ts-expect-error The clipboard channel is private to the preload.
    assert.throws(() => bridge.ipc.invoke(channel, 'text'), /Blocked renderer IPC channel/);
    // @ts-expect-error Untrusted callers can pass a non-string.
    assert.equal(await bridge.clipboard.writeText(42), false);
    assert.equal(await bridge.clipboard.writeText('x'.repeat(1024 * 1024 + 1)), false);
    assert.deepEqual(fixture.invoked, []);
    assert.equal(await bridge.clipboard.writeText('catalogue hash'), true);
    assert.deepEqual(fixture.invoked, [[channel, ['catalogue hash']]]);
    assert.deepEqual(fixture.sent, []);

    for (const result of [false, undefined, { status: 'error' }]) {
      fixture.dependencies.ipcRenderer.invoke = async () => result;
      assert.equal(await bridge.clipboard.writeText('hash'), false);
    }
    fixture.dependencies.ipcRenderer.invoke = async () => { throw new Error('private details'); };
    assert.equal(await bridge.clipboard.writeText('hash'), false);
  }
});

test('preload exposes only bounded utility calls', () => {
  const fixture = createDependencies();
  const bridge = createTheatrumBridge(fixture.dependencies);

  assert.equal(bridge.files.getPathForFile(new File([], 'chosen-file.jpg')), '/workspace/chosen-file.jpg');
  assert.deepEqual(fixture.sent, [
    ['register-user-file-path', ['/workspace/chosen-file.jpg']],
  ]);
  bridge.webFrame.setZoomFactor(1.25);
  assert.deepEqual(fixture.zoomFactors, [1.25]);
  assert.throws(() => bridge.webFrame.setZoomFactor(0.49), /between 0.5 and 3/);
  assert.equal(bridge.platform, 'darwin');
});

// Type-check misuse of valid channels as well as names outside the allowlist.
function checkChannelArguments(ipc: ElectronService['ipcRenderer'], document: FinalObject): void {
  // @ts-expect-error Saving without the delivery revision could overwrite newer catalogue changes.
  void ipc.invoke('save-current-vha-file', document);
  // @ts-expect-error Rescan expects the folder index before the scope.
  ipc.send('rescan-source-folder-scope', 'subfolder', 0, true);
  // @ts-expect-error The first payload after the event is a video, not a path.
  ipc.on('new-video-meta', (_event, _item: string) => undefined);
}
void checkChannelArguments;

test('typed renderer calls preserve delivery revisions, hide the event and reject malformed acknowledgements', async () => {
  const fixture = createDependencies();
  const bridge = loadSandboxedPreload(fixture.dependencies);
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'theatrum');
  Object.defineProperty(globalThis, 'theatrum', { value: bridge, configurable: true });
  let service: ElectronService;
  try {
    service = new ElectronService();
  } finally {
    if (prior) {
      Object.defineProperty(globalThis, 'theatrum', prior);
    } else {
      Reflect.deleteProperty(globalThis, 'theatrum');
    }
  }
  const ipc = service.ipcRenderer;
  const document: FinalObject = {
    addTags: [], removeTags: [], images: [], hubName: 'sample', inputDirs: {}, numOfFolders: 0, version: 3,
    screenshotSettings: { clipHeight: 144, clipSnippetLength: 1, clipSnippets: 0, fixed: true, height: 288, n: 10 },
  };
  ipc.send('load-this-vha-file', '/two.scaena', document, 'read-only', 7);
  assert.deepEqual(fixture.sent, [['load-this-vha-file', ['/two.scaena', document, 'read-only', 7]]]);
  const events: unknown[][] = [];
  const dispose = ipc.on('new-video-meta', (...args) => events.push(args));
  const item = { ...NewImageElement(), hash: 'sample' };
  fixture.listeners['new-video-meta']({ privilegedEvent: true }, item, '/one', 8);
  assert.deepEqual(events, [[undefined, item, '/one', 8]]);
  dispose();
  assert.deepEqual(fixture.listeners, {});

  await assert.rejects(ipc.invoke('save-current-vha-file', document, 8), /invalid response/);
  assert.deepEqual(fixture.invoked, [['save-current-vha-file', [document, 8]]]);
  for (const result of [{ status: 'saved' }, { status: 'busy', error: 'busy' }, { status: 'read-only', error: 'denied' }]) {
    fixture.dependencies.ipcRenderer.invoke = async () => result;
    assert.deepEqual(await ipc.invoke('save-current-vha-file', document, 8), result);
  }
});

test('invoke replies are validated against the original request channel', () => {
  const privacy = { systemRecentDocuments: false, systemThumbnailFallback: false, unsaved: null };
  const file = { status: 'success', fileName: 'metadata.json' };
  assert.ok(isRendererInvokeResult('get-system-privacy', privacy));
  assert.ok(isRendererInvokeResult('set-system-privacy', null));
  assert.equal(isRendererInvokeResult('get-system-privacy', null), false);
  assert.equal(isRendererInvokeResult('set-system-privacy', { ...privacy, unsaved: 'wrong' }), false);
  assert.ok(isRendererInvokeResult('export-catalogue-metadata', file));
  assert.equal(isRendererInvokeResult('import-catalogue-metadata', file), false);
  assert.ok(isRendererInvokeResult('import-catalogue-metadata', { ...file, contents: '{}' }));
  assert.ok(isRendererInvokeResult('export-vha2-catalogue', { status: 'exported', fileName: 'test.vha2' }));
  assert.equal(isRendererInvokeResult('save-current-vha-file', { status: 'success' }), false);
  assert.equal(isRendererInvokeResult('save-current-vha-file', { status: 'error' }), false);
  assert.equal(isRendererInvokeResult('save-current-vha-file', { status: 'saved', error: 'failed' }), false);
  const update = 'update-source-folder-ignored-subdirectories';
  assert.ok(isRendererInvokeResult(update, { applied: true, wasWatching: false, ignoredSubdirectories: ['photos'] }));
  assert.ok(isRendererInvokeResult(update, { status: 'read-only', error: 'denied' }));
  assert.equal(isRendererInvokeResult(update, { applied: true, wasWatching: false, ignoredSubdirectories: [0] }), false);
  assert.equal(isRendererInvokeResult(update, {
    applied: true, wasWatching: false, ignoredSubdirectories: [], status: 'busy', error: 'wait',
  }), false);
});
