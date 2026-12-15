import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { format } from 'node:util';
import { NewImageElement } from '../interfaces/final-object.interface';
import { buildCatalogueMediaLocationAuthority } from './catalogue-media-authority';
import { spawn_ffmpeg_and_run_detailed } from './main-extract';
import { GLOBALS } from './main-globals';
import type * as MainIpc from './main-ipc';
import type * as MainSupport from './main-support';
import { writeJsonAtomically } from './vha-file-persistence';

function captureLogs(t: TestContext): string[] {
  const output: string[] = [];
  for (const method of ['log', 'warn', 'error'] as const) {
    t.mock.method(console, method, (...args: unknown[]) => {
      output.push(format(...args.map(arg => Buffer.isBuffer(arg) ? arg.toString() : arg)));
    });
  }
  return output;
}

test('watcher setup, native file errors and rename confirmation keep paths out of logs', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-fixture-'));
  const saved = { ...GLOBALS };
  t.after(() => {
    Object.assign(GLOBALS, saved);
    fs.rmSync(root, { force: true, recursive: true });
  });
  const item = { ...NewImageElement(), fileName: 'private-original.mp4', hash: 'synthetic' };
  const missing = { ...item, fileName: 'private-missing.mp4', hash: 'missing' };
  const target = 'private-target.mp4';
  fs.writeFileSync(path.join(root, item.fileName), 'synthetic media');
  let dialogDetails = '';
  let attempts = 0;
  const electron = {
    BrowserWindow: { getFocusedWindow: () => undefined },
    dialog: {
      showMessageBox: async ({ detail }: { detail: string }) => {
        dialogDetails = detail;
        return { response: 1 }; // Cancel before changing the file.
      },
    },
    shell: {
      openPath: async (file: string) => {
        attempts++;
        if (attempts === 1) { return 'Cannot open ' + file; }
        throw new Error('Native failure for ' + file);
      },
    },
  };

  // Load the real watcher and IPC handlers with only Electron replaced.
  const modules = require('node:module');
  const load = modules._load;
  const stub = t.mock.method(modules, '_load', function(request: string, ...args: unknown[]) {
    return request === 'electron' ? electron : load.call(this, request, ...args);
  });
  const { setUpIpcMessages } = require('./main-ipc.ts') as typeof MainIpc;
  const { setUpDirectoryWatchers } = require('./main-support.ts') as typeof MainSupport;
  stub.mock.restore();

  const output = captureLogs(t);
  const received: unknown[][] = [];
  const sender = {
    isDestroyed: () => false,
    send: (...args: unknown[]) => received.push(args),
  };
  GLOBALS.angularApp = { sender };
  GLOBALS.authorizedCatalogueMediaLocations = buildCatalogueMediaLocationAuthority([item, missing]);
  GLOBALS.selectedSourceFolders = { 0: { path: root, watch: false } };
  const listeners = new Map<string, (...args: unknown[]) => void>();
  setUpIpcMessages({
    on: (name: string, callback: (...args: unknown[]) => void) => listeners.set(name, callback),
    handle: () => undefined,
  }, undefined, root, {}, () => true);

  // A skipped source must not leak its path, even before access is approved.
  setUpDirectoryWatchers(GLOBALS.selectedSourceFolders, [item], false);
  GLOBALS.authorizedSourceFolderPaths = new Set([root]);
  GLOBALS.authorizedSourceFolderRealPaths = new Map([[root, fs.realpathSync.native(root)]]);
  listeners.get('open-in-explorer')!({ sender }, missing);
  listeners.get('open-media-file')!({ sender }, item);
  listeners.get('open-media-file')!({ sender }, item);
  listeners.get('try-to-rename-this-file')!({ sender }, item, target, 0);
  await new Promise<void>(resolve => setImmediate(resolve));

  assert.equal(attempts, 2);
  assert.equal(received.filter(([name]) => name === 'file-not-found').length, 2);
  assert.ok(dialogDetails.includes(item.fileName) && dialogDetails.includes(target));
  assert.ok(received.some(([name, , success]) => name === 'rename-file-response' && success === false));
  assert.ok(output.some(line => line.includes('not been authorized')));
  assert.ok(output.some(line => line.includes('Unable to open')));
  assert.doesNotMatch(output.join('\n'), /private-(?:fixture|original|target|missing)/);
});

test('debug diagnostics drain FFmpeg streams without printing embedded titles or paths', async t => {
  const output = captureLogs(t);
  const saved = GLOBALS.debug;
  t.after(() => { GLOBALS.debug = saved; });
  GLOBALS.debug = true;
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  const result = spawn_ffmpeg_and_run_detailed([], 1000, 'clip', () => child);
  assert.ok(child.stdout.emit('data', Buffer.from('title=private-title')));
  assert.ok(child.stderr.emit('data', Buffer.from('decoder failed on private-video.mp4')));
  child.emit('exit', 1);
  assert.equal((await result).success, false);
  assert.doesNotMatch(output.join('\n'), /private-(?:title|video)/);
});

test('a directory sync failure is visible without logging the saved path or native error', {
  skip: process.platform === 'win32', // The writer skips directory sync on Windows.
}, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-fixture-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const file = path.join(root, 'private-filename.json');
  const output = captureLogs(t);
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    if (args[0] === root) {
      throw new Error('private-native-error ' + root);
    }
    return open(...args);
  });
  await writeJsonAtomically(file, '{}');
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
  assert.ok(output.some(line => line.includes('Unable to sync')));
  assert.doesNotMatch(output.join('\n'), /private-(?:fixture|filename|native-error)/);
});
