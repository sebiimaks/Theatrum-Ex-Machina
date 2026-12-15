import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import type * as AsyncExtract from './main-extract-async';
import type * as MainSupport from './main-support';
import { GLOBALS } from './main-globals';

test('closing a watcher before ready releases only its own import queue pause', t => {
  const makeQueue = () => ({
    drain: () => undefined,
    idle: () => true,
    pause: t.mock.fn(),
    resume: t.mock.fn(),
  });
  const queues: ReturnType<typeof makeQueue>[] = [];
  const watchers: EventEmitter[] = [];
  const modules = require('node:module');
  const load = modules._load;
  const stub = t.mock.method(modules, '_load', function(request: string, ...args: unknown[]) {
    if (request === 'electron') { return {}; }
    if (request === 'async') {
      return { queue: () => {
        const queue = makeQueue();
        queues.push(queue);
        return queue;
      } };
    }
    if (request === 'chokidar') {
      return { watch: () => {
        const watcher = Object.assign(new EventEmitter(), { close: async () => undefined });
        watchers.push(watcher);
        return watcher;
      } };
    }
    return load.call(this, request, ...args);
  });
  const {
    startConfirmedSourceWatcher, closeWatcher, closeAllWatchers,
  } = require('./main-extract-async.ts') as typeof AsyncExtract;
  stub.mock.restore();

  const saved = { ...GLOBALS };
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'watcher-startup-')));
  t.after(() => {
    closeAllWatchers();
    Object.assign(GLOBALS, saved);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const first = path.join(root, 'first');
  const second = path.join(root, 'second');
  fs.mkdirSync(first);
  fs.mkdirSync(second);
  const completed: number[] = [];
  const send = (name: string, ...args: unknown[]) => {
    if (name === 'all-files-found-in-dir') {
      assert.ok(typeof args[0] === 'number');
      completed.push(args[0]);
    }
  };
  GLOBALS.angularApp = { sender: { id: 1, send, isDestroyed: () => false } };
  Object.assign(GLOBALS, { winRef: { setProgressBar: () => undefined } });
  GLOBALS.selectedOutputFolder = root;
  GLOBALS.selectedSourceFolders = { 0: { path: first, watch: true }, 1: { path: second, watch: true } };
  GLOBALS.authorizedSourceFolderPaths = new Set([first, second]);
  GLOBALS.authorizedSourceFolderRealPaths = new Map([[first, first], [second, second]]);
  GLOBALS.authorizedSourceWatchPaths = new Set([second]);

  const startFirst = () => startConfirmedSourceWatcher(first, 0, first);
  GLOBALS.catalogueAccessMode = 'read-write';
  assert.throws(startFirst, /watching grant/);
  GLOBALS.authorizedSourceWatchPaths.add(first);
  GLOBALS.catalogueAccessMode = 'read-only';
  assert.throws(startFirst, /watching grant/);
  GLOBALS.catalogueAccessMode = 'read-write';
  assert.throws(() => startConfirmedSourceWatcher(first, 0, second), /watching grant/);
  assert.equal(watchers.length, 0);

  startFirst();
  startConfirmedSourceWatcher(second, 1, second);
  assert.deepEqual(queues.map(queue => queue.pause.mock.callCount()), [2, 2]);
  closeWatcher(0);
  closeWatcher(0);
  assert.deepEqual(queues.map(queue => queue.resume.mock.callCount()), [0, 0]);
  watchers[1].emit('ready');
  assert.deepEqual(queues.map(queue => queue.resume.mock.callCount()), [1, 1]);
  watchers[0].emit('ready');
  watchers[0].emit('error', new Error('Late event after closure'));
  closeWatcher(1);
  assert.deepEqual(queues.map(queue => queue.resume.mock.callCount()), [1, 1]);
  assert.deepEqual(completed, [1]);

  // Cancelling the only remaining scan must also work without a ready event.
  startFirst();
  closeWatcher(0);
  assert.deepEqual(queues.map(queue => queue.resume.mock.callCount()), [2, 2]);
});

test('only the original open window and committed catalogue can start a delayed first scan', t => {
  const saved = { ...GLOBALS };
  t.after(() => { Object.assign(GLOBALS, saved); });
  const modules = require('node:module');
  const load = modules._load;
  const stub = t.mock.method(modules, '_load', function(request: string, ...args: unknown[]) {
    return request === 'electron' ? {} : load.call(this, request, ...args);
  });
  const extract = require('./main-extract-async.ts') as typeof AsyncExtract;
  const { setUpDirectoryWatchers } = require('./main-support.ts') as typeof MainSupport;
  stub.mock.restore();

  const root = fs.realpathSync.native(path.resolve('node'));
  const send = t.mock.fn();
  let destroyed = false;
  GLOBALS.angularApp = { sender: { id: 1, send, isDestroyed: () => destroyed } };
  GLOBALS.currentlyOpenVhaFile = path.resolve('new.scaena');
  GLOBALS.selectedSourceFolders = { 0: { path: root, watch: false } };
  GLOBALS.authorizedSourceFolderPaths = new Set([root]);
  GLOBALS.authorizedSourceFolderRealPaths = new Map([[root, root]]);

  let completeAccess: (error: NodeJS.ErrnoException | null) => void;
  t.mock.method(fs, 'access', (_path, _mode, callback) => { completeAccess = callback; });
  const scan = t.mock.method(extract, 'startFileSystemWatching', () => undefined);

  setUpDirectoryWatchers(GLOBALS.selectedSourceFolders, [], true);
  // Preparing a switch advances the generation and saving may clone the sources.
  // If the next hub fails to open, the original source authority remains in use.
  GLOBALS.catalogueSessionGeneration++;
  GLOBALS.selectedSourceFolders = { 0: { path: root, watch: false } };
  completeAccess(null);
  assert.deepEqual(scan.mock.calls.map(call => call.arguments), [[root, 0, false]]);
  assert.equal(send.mock.callCount(), 1);

  setUpDirectoryWatchers(GLOBALS.selectedSourceFolders, [], true);
  GLOBALS.catalogueSessionGeneration++;
  GLOBALS.authorizedSourceFolderRealPaths = new Map([[root, root]]);
  completeAccess(null);
  assert.equal(scan.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 1);

  setUpDirectoryWatchers(GLOBALS.selectedSourceFolders, [], true);
  destroyed = true;
  completeAccess(null);
  assert.equal(scan.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 1);

  destroyed = false;
  setUpDirectoryWatchers(GLOBALS.selectedSourceFolders, [], true);
  GLOBALS.angularApp = { sender: { id: 1, send, isDestroyed: () => false } };
  completeAccess(null);
  assert.equal(scan.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 1);
});
