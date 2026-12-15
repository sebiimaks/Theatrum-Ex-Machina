import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as ts from 'typescript';

import type { TheatrumElectronBridge } from '../interfaces/electron-bridge.ts';
import { createTheatrumBridge, type PreloadBridgeDependencies } from '../interfaces/preload-bridge.ts';

function createDependencies() {
  const sent: [string, unknown[]][] = [];
  const invoked: [string, unknown[]][] = [];
  const listeners = new Map<string, (...args: any[]) => void>();
  const removed: [string, (...args: any[]) => void][] = [];
  const zoomFactors: number[] = [];

  return {
    dependencies: {
      ipcRenderer: {
        invoke: async (channel: string, ...args: unknown[]): Promise<unknown> => {
          invoked.push([channel, args]);
          return channel === 'write-clipboard-text' ? true : { channel };
        },
        on: (channel: string, listener: (...args: any[]) => void): void => { listeners.set(channel, listener); },
        removeListener: (channel: string, listener: (...args: any[]) => void): void => {
          removed.push([channel, listener]);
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
  const fixture = createDependencies();
  const bridge = createTheatrumBridge(fixture.dependencies);
  const received: unknown[][] = [];

  bridge.ipc.send('choose-input', 'allowed');
  assert.deepEqual(fixture.sent, [['choose-input', ['allowed']]]);
  assert.deepEqual(await bridge.ipc.invoke('import-catalogue-metadata', { version: 1 }), {
    channel: 'import-catalogue-metadata',
  });
  assert.deepEqual(fixture.invoked, [['import-catalogue-metadata', [{ version: 1 }]]]);

  const dispose = bridge.ipc.on('settings-returning', (...args: unknown[]) => received.push(args));
  fixture.listeners.get('settings-returning')?.({ privilegedEvent: true }, 'saved settings', 'en');
  assert.deepEqual(received, [['saved settings', 'en']]);
  dispose();
  assert.equal(fixture.removed[0][0], 'settings-returning');

  assert.throws(() => bridge.ipc.send('not-an-ipc-channel' as any), /Blocked renderer IPC channel/);
  assert.throws(() => bridge.ipc.on('not-an-ipc-channel' as any, () => undefined), /Blocked renderer IPC channel/);
  assert.throws(() => bridge.ipc.invoke('not-an-ipc-channel' as any), /Blocked renderer IPC channel/);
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
    assert.throws(() => bridge.ipc.send(channel as never, 'text'), /Blocked renderer IPC channel/);
    assert.throws(() => bridge.ipc.invoke(channel as never, 'text'), /Blocked renderer IPC channel/);
    assert.equal(await bridge.clipboard.writeText(42 as unknown as string), false);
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

  assert.equal(bridge.files.getPathForFile({} as File), '/workspace/chosen-file.jpg');
  assert.deepEqual(fixture.sent, [
    ['register-user-file-path', ['/workspace/chosen-file.jpg']],
  ]);
  bridge.webFrame.setZoomFactor(1.25);
  assert.deepEqual(fixture.zoomFactors, [1.25]);
  assert.throws(() => bridge.webFrame.setZoomFactor(0.49), /between 0.5 and 3/);
  assert.equal(bridge.platform, 'darwin');
});
