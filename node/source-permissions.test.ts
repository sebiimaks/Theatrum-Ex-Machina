import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as ts from 'typescript';

import type { InputSources } from '../interfaces/final-object.interface';
import { configuredSourceRootsEqual } from '../interfaces/source-folder-path';
import { normalizeAbsolutePath, reviewPersistedSourceAccessRequests } from './local-operation-safety';
import { formatSystemCounts, setSystemLanguage, systemMessages } from './system-messages';
import { SourceFolderConnections, sourceProbeTimeoutMs } from './source-folder-connections';

// Exercise the real permission sheets and coordinator together without starting
// Electron or reading the user's settings. Only the OS and persistence are fakes.
const main = readFileSync(path.resolve('main.ts'), 'utf8');
const start = main.indexOf('function pathForNativeDialog(');
const end = main.indexOf('function reconcileSourceFoldersBeforeCatalogueSwitch(');
assert.ok(start > 0 && end > start);
const code = ts.transpileModule(main.slice(start, end), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const catalogue = path.resolve('synthetic.scaena');
const root = path.resolve('synthetic-media');
const replacement = path.resolve('different-media');

function fixture(inputDirs: InputSources = { 0: { path: root, watch: true } }) {
  const access = new Map<string, boolean>();
  const watch = new Map<string, boolean>();
  const events: string[] = [];
  const watching = new Map<number, string>();
  const dialogs: string[] = [];
  const details: string[] = [];
  const state = {
    catalogueSessionGeneration: 1,
    currentlyOpenVhaFile: catalogue,
    selectedSourceFolders: inputDirs,
    catalogueAccessMode: 'read-write',
    authorizedSourceFolderPaths: new Set<string>(),
    authorizedSourceFolderRealPaths: new Map<string, string>(),
    authorizedSourceWatchPaths: new Set<string>(),
    angularApp: { sender: {
      isDestroyed: () => false,
      send: (event: string) => events.push(event),
    } },
  };
  const native = {
    probe: async (_sourcePath: string): Promise<string | undefined> => root,
    respond: async () => 0,
  };
  const current = () => state.catalogueSessionGeneration === 1;
  const api = runInNewContext(code + `
    ({
      connections: sourceFolderConnections,
      open: async () => {
        const grant = await authorizePersistedSourceAccess({ inputDirs }, catalogue, current);
        const watches = await authorizePersistedSourceWatches({ inputDirs }, catalogue, grant, 1);
        return { paths: grant.paths, watches };
      },
    })
  `, {
    catalogue, inputDirs, current, path, configuredSourceRootsEqual, formatSystemCounts, systemMessages,
    GLOBALS: state, CatalogueOpenSupersededError: Error,
    SourceFolderConnections, sourceProbeTimeoutMs,
    win: { isVisible: () => true, isDestroyed: () => false },
    assertCurrentCatalogueOpenOperation: () => assert.ok(current()),
    isCurrentCatalogueOpenOperation: current,
    normalizeAbsolutePath, reviewPersistedSourceAccessRequests,
    resolveReconnectSourceRoot: (sourcePath: string) => native.probe(sourcePath),
    dialog: { showMessageBox: async (_window: unknown, options: { title: string; detail: string; defaultId: number; cancelId: number }) => {
      assert.equal(options.defaultId, 1);
      assert.equal(options.cancelId, 1);
      dialogs.push(options.title);
      details.push(options.detail);
      return { response: await native.respond() };
    } },
    sourceAccessDecision: (_settings: string, _hub: string, identity: string) => access.get(identity),
    sourceWatchDecision: (_settings: string, _hub: string, identity: string) => watch.get(identity),
    rememberSourceAccessDecision: (_settings: string, hub: string, identity: string, allow: boolean) => {
      assert.equal(hub, catalogue);
      access.set(identity, allow);
    },
    rememberSourceWatchDecision: (_settings: string, hub: string, identity: string, allow: boolean) => {
      assert.equal(hub, catalogue);
      watch.set(identity, allow);
    },
    closeWatcher: (index: number) => watching.delete(index),
    hasSourceWatcher: (index: number) => watching.has(index),
    startConfirmedSourceWatcher: (_root: string, index: number, identity: string) => watching.set(index, identity),
  }) as {
    connections: SourceFolderConnections;
    open(): Promise<{paths: Set<string>; watches: Set<string>}>;
  };
  return { ...api, state, native, events, watching, access, watch, dialogs, details };
}

test('startup and reconnect each require watching permission and a writable catalogue', async () => {
  const f = fixture();
  const review = await f.open();
  assert.deepEqual(f.dialogs, ['Allow Catalogue Folder Access?', 'Allow Automatic Folder Watching?']);
  assert.deepEqual([...review.paths], [root]);
  assert.deepEqual([...review.watches], [root]);
  await f.connections.refresh();
  assert.equal(f.watching.get(0), root);
  assert.deepEqual(f.events, ['directory-now-connected']);
  f.native.probe = async () => replacement;
  f.access.set(replacement, true);
  await f.connections.refresh();
  assert.equal(f.watching.size, 0);
  assert.equal(f.state.authorizedSourceWatchPaths.size, 0);
  assert.equal(f.state.authorizedSourceFolderRealPaths.get(root), replacement);
  assert.deepEqual(f.events.slice(-2), ['directory-now-disconnected', 'directory-now-connected']);
  f.state.catalogueAccessMode = 'read-only';
  f.native.probe = async () => root;
  await f.connections.refresh();
  assert.equal(f.watching.size, 0);
  assert.equal(f.dialogs.length, 2);
});

test('translated access and watch requests still show the reviewed path and batch counts', async t => {
  t.after(() => { setSystemLanguage('en'); });
  assert.equal(setSystemLanguage('ja'), true);
  const f = fixture();
  const review = await f.open();
  assert.deepEqual(f.dialogs, [systemMessages.accessTitle, systemMessages.watchTitle]);
  for (const detail of f.details) {
    assert.ok(detail.split('\n').includes(root));
    assert.ok(detail.includes(formatSystemCounts(systemMessages.folderGroup, { group: 1, total: 1 })));
    assert.doesNotMatch(detail, /{{|undefined/);
  }
  assert.deepEqual([...review.watches], [root]);
});

test('access groups count only distinct watched paths shown in that group', async () => {
  const folders = Array.from({ length: 11 }, (_, index) => path.join(root, String(index)));
  const sources: InputSources = folders.map((folder, index) => ({ path: folder, watch: index === 10 }));
  sources[11] = { path: folders[10], watch: true };
  const f = fixture(sources);
  f.native.probe = async sourcePath => sourcePath;
  const review = await f.open();

  assert.deepEqual(f.dialogs, [systemMessages.accessTitle, systemMessages.accessTitle, systemMessages.watchTitle]);
  assert.ok(f.details[0].includes(systemMessages.watchNone));
  assert.ok(!f.details[0].split('\n').includes(folders[10]));
  assert.ok(f.details[1].includes(formatSystemCounts(systemMessages.watchCount, { count: 1 })));
  assert.equal(f.details[1].split('\n').filter(line => line === folders[10]).length, 1);
  assert.deepEqual([...review.paths], folders);
  assert.deepEqual([...review.watches], [folders[10]]);
});

test('a changed source while the startup watching sheet is open gains no watching grant', async () => {
  const f = fixture();
  f.access.set(root, true);
  f.native.respond = async () => {
    f.native.probe = async () => replacement;
    return 0;
  };
  assert.equal((await f.open()).watches.size, 0);
  assert.equal(f.watch.size, 0);
});

test('a change during the access sheet or final reconnect probe cannot publish access', async () => {
  for (const changeAt of [2, 3]) {
    const f = fixture();
    let count = 0;
    f.native.probe = async () => ++count >= changeAt ? replacement : root;
    await f.connections.refresh();
    assert.equal(f.access.has(replacement), false);
    assert.equal(f.access.has(root), changeAt === 3);
    assert.equal(f.state.authorizedSourceFolderPaths.size, 0);
    assert.equal(f.state.authorizedSourceFolderRealPaths.size, 0);
    assert.deepEqual(f.events, ['directory-now-disconnected']);
  }
});

test('a denial is remembered for the reviewed root even if it goes offline', async () => {
  const f = fixture();
  f.native.respond = async () => {
    f.native.probe = async () => undefined;
    return 1;
  };
  await f.connections.refresh();
  f.native.probe = async () => root;
  await f.connections.refresh();
  assert.equal(f.dialogs.length, 1);
  assert.equal(f.access.get(root), false);
  assert.equal(f.state.authorizedSourceFolderPaths.size, 0);
});

test('a superseded permission sheet never saves a decision or stacks over another sheet', async () => {
  const f = fixture();
  let show: () => void;
  let respond: (choice: number) => void;
  const shown = new Promise<void>(resolve => { show = resolve; });
  const answer = new Promise<number>(resolve => { respond = resolve; });
  f.native.respond = () => { show(); return answer; };
  const old = f.connections.refresh();
  await shown;
  f.connections.reset();
  const next = f.open();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dialogs.length, 1);
  f.state.catalogueSessionGeneration++;
  respond(0);
  await old;
  await assert.rejects(next);
  assert.equal(f.dialogs.length, 1);
  assert.equal(f.access.size, 0);
  assert.equal(f.state.authorizedSourceFolderPaths.size, 0);
  assert.deepEqual(f.events, []);
});

test('a readable network root slower than the startup budget is approved just once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  f.native.probe = () => new Promise(resolve => setTimeout(() => resolve(root), 2000));
  const poll = f.connections.refresh();
  for (let i = 0; i < 3; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(2000);
  }
  await poll;
  assert.equal(f.access.get(root), true);
  assert.deepEqual(f.events, ['directory-now-connected']);
  f.native.probe = async () => root;
  await f.connections.refresh();
  assert.equal(f.dialogs.length, 1);
});

test('retargeting equivalent configured paths keeps both newly approved watchers active', async () => {
  const f = fixture();
  Object.assign(f.state.selectedSourceFolders, { 1: { path: root + path.sep, watch: true } });
  for (const identity of [root, replacement]) {
    f.access.set(identity, true);
    f.watch.set(identity, true);
  }
  await f.connections.refresh();
  assert.equal(f.watching.size, 2);
  f.native.probe = async () => replacement;
  await f.connections.refresh();
  await f.connections.refresh();
  assert.equal(f.watching.get(0), replacement);
  assert.equal(f.watching.get(1), replacement);
});
