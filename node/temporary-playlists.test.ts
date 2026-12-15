import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { NewImageElement } from '../interfaces/final-object.interface';
import { buildCatalogueMediaLocationAuthority } from './catalogue-media-authority';
import { GLOBALS } from './main-globals';
import type * as MainIpc from './main-ipc';
import { TemporaryPlaylists, temporaryPlaylists } from './temporary-playlists';

const contents = '[playlist]\nNumberOfEntries=1\nFile1=' + path.resolve('synthetic/video.mp4') + '\nTitle1=Video\n';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'theatrum-playlist-'));
  const support = path.join(root, 'support');
  fs.mkdirSync(support, { mode: 0o700 });
  const playlists = new TemporaryPlaylists();
  t.after(() => {
    playlists.cleanupOnExit();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, support, playlists };
}

function age(...paths: string[]): void {
  const old = new Date(Date.now() - 120_000);
  for (const entry of paths) { fs.utimesSync(entry, old, old); }
}

test('each player handoff is private for one minute and removed independently', async t => {
  const { support, playlists } = fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = await playlists.create(support, contents);
  const second = await playlists.create(support, contents);
  assert.notEqual(first.filePath, second.filePath);
  assert.equal(fs.readFileSync(second.filePath, 'utf8'), contents);
  if (process.getuid) {
    assert.equal(fs.statSync(second.filePath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(second.filePath)).mode & 0o777, 0o700);
  }
  first.remove();
  first.remove();
  assert.equal(fs.existsSync(first.filePath), false);
  t.mock.timers.tick(59_999);
  assert.ok(fs.existsSync(second.filePath));
  t.mock.timers.tick(1);
  assert.deepEqual(fs.readdirSync(support), []);
});

test('cleanup uses file timestamps finalised on close and preserves subsequent edits', async t => {
  const { support, playlists } = fixture(t);
  // Simulate a filesystem that reports an earlier modification time to the writer.
  const stat = fs.fstatSync;
  const writer = t.mock.method(fs, 'fstatSync', (fd: number) => {
    const stats = stat(fd);
    stats.mtimeMs -= 2000;
    return stats;
  });
  const first = await playlists.create(support, contents);
  const edited = await playlists.create(support, contents);
  writer.mock.restore();
  fs.appendFileSync(edited.filePath, 'changed');
  playlists.cleanupOnExit();
  assert.equal(fs.existsSync(first.filePath), false);
  assert.equal(fs.readFileSync(edited.filePath, 'utf8'), contents + 'changed');
});

test('quit cleans up immediately, including during a write, and prevents new handoffs', async t => {
  const { support, playlists } = fixture(t);
  await playlists.create(support, contents);
  const pending = playlists.create(support, contents);
  playlists.cleanupOnExit();
  assert.deepEqual(fs.readdirSync(support), []);
  await assert.rejects(pending);
  await assert.rejects(playlists.create(support, contents));
  assert.deepEqual(fs.readdirSync(support), []);
});

test('exit never removes an exchanged file, a redirected folder or unrelated siblings', async t => {
  const { support, playlists, root } = fixture(t);
  const replaced = await playlists.create(support, contents);
  const redirected = await playlists.create(support, contents);
  const mixed = await playlists.create(support, contents);
  fs.renameSync(replaced.filePath, path.join(root, 'original.pls'));
  fs.writeFileSync(replaced.filePath, 'replacement', { mode: 0o600 });
  const moved = path.join(root, 'moved');
  fs.renameSync(path.dirname(redirected.filePath), moved);
  fs.symlinkSync(moved, path.dirname(redirected.filePath), 'dir');
  const sibling = path.join(path.dirname(mixed.filePath), 'unrelated');
  fs.writeFileSync(sibling, 'keep me');
  playlists.cleanupOnExit();
  assert.equal(fs.readFileSync(replaced.filePath, 'utf8'), 'replacement');
  assert.equal(fs.readFileSync(redirected.filePath, 'utf8'), contents);
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'keep me');
  assert.equal(fs.existsSync(mixed.filePath), false);
});

test('startup recovers old generated playlists, leaving active, recent or ambiguous candidates alone', async t => {
  const { support, playlists, root } = fixture(t);
  const candidate = (name: string, bytes = contents): string => {
    const directory = path.join(support, name);
    const file = path.join(directory, 'playlist.pls');
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    age(file, directory);
    return file;
  };
  const stale = candidate('playlist-c9M4Bn');
  const active = await playlists.create(support, contents);
  age(active.filePath, path.dirname(active.filePath));
  const fresh = candidate('playlist-Fresh1');
  fs.utimesSync(fresh, new Date(), new Date());
  const freshDir = candidate('playlist-Fresh2');
  fs.utimesSync(path.dirname(freshDir), new Date(), new Date());
  const userFile = candidate('playlist-Abcd12', 'my own playlist');
  const relative = candidate('playlist-RelPls', contents.replace(/File1=[^\n]+/, 'File1=relative/video.mp4'));
  const badName = candidate('playlist-Archive');
  const extra = candidate('playlist-Extra1');
  fs.writeFileSync(path.join(path.dirname(extra), 'other'), 'keep');
  age(path.dirname(extra));
  const linked = candidate('playlist-Linked');
  fs.linkSync(linked, path.join(root, 'another.pls'));
  const retained = [active.filePath, fresh, freshDir, userFile, relative, badName, extra, linked];
  if (process.getuid) {
    const shared = candidate('playlist-Shared');
    fs.chmodSync(shared, 0o644);
    const sharedDir = candidate('playlist-Public');
    fs.chmodSync(path.dirname(sharedDir), 0o755);
    retained.push(shared, sharedDir);
  }
  await playlists.cleanupStale(support);
  assert.equal(fs.existsSync(path.dirname(stale)), false);
  for (const file of retained) { assert.ok(fs.existsSync(file), path.basename(path.dirname(file))); }
});

test('rapid restarts retry only unchanged candidates once, after the full player grace period', async t => {
  const { support, playlists } = fixture(t);
  const candidate = (): string => {
    const directory = fs.mkdtempSync(path.join(support, 'playlist-'));
    const file = path.join(directory, 'playlist.pls');
    fs.writeFileSync(file, contents, { mode: 0o600 });
    return file;
  };
  const fresh = candidate();
  const changed = candidate();
  const replaced = candidate();
  const mixed = candidate();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() + 1000 });
  await playlists.cleanupStale(support);
  const later = candidate();
  fs.appendFileSync(changed, 'user data');
  fs.renameSync(replaced, path.join(support, 'original.pls'));
  fs.writeFileSync(replaced, contents, { mode: 0o600 });
  fs.writeFileSync(path.join(path.dirname(mixed), 'another'), 'keep');
  t.mock.timers.tick(59_999);
  assert.ok(fs.existsSync(fresh));
  t.mock.timers.tick(1);
  assert.equal(fs.existsSync(path.dirname(fresh)), false);
  t.mock.timers.tick(60_000);
  for (const file of [changed, replaced, mixed, later]) { assert.ok(fs.existsSync(file)); }
});

test('startup skips symlinks at every level and detects changes during inspection', async t => {
  const { support, playlists, root } = fixture(t);
  const actualDir = path.join(root, 'other');
  const target = path.join(actualDir, 'playlist.pls');
  fs.mkdirSync(actualDir, { mode: 0o700 });
  fs.writeFileSync(target, contents, { mode: 0o600 });
  age(target, actualDir);
  fs.symlinkSync(actualDir, path.join(support, 'playlist-Dir123'), 'dir');
  const linkedDir = path.join(support, 'playlist-File12');
  fs.mkdirSync(linkedDir, { mode: 0o700 });
  fs.symlinkSync(target, path.join(linkedDir, 'playlist.pls'));
  age(linkedDir);
  const changedDir = path.join(support, 'playlist-Change');
  const changed = path.join(changedDir, 'playlist.pls');
  fs.mkdirSync(changedDir, { mode: 0o700 });
  fs.writeFileSync(changed, contents, { mode: 0o600 });
  age(changed, changedDir);
  const alias = path.join(root, 'alias');
  fs.symlinkSync(support, alias, 'dir');
  await playlists.cleanupStale(alias);
  assert.ok(fs.existsSync(changed));
  await assert.rejects(playlists.create(alias, contents));
  const read = fs.readSync;
  const inspect = t.mock.method(fs, 'readSync', (...args: Parameters<typeof fs.readSync>) => {
    const count = read(...args);
    fs.renameSync(changed, path.join(root, 'old.pls'));
    fs.writeFileSync(changed, 'replacement', { mode: 0o600 });
    return count;
  });
  await playlists.cleanupStale(support);
  inspect.mock.restore();
  assert.equal(fs.readFileSync(changed, 'utf8'), 'replacement');
  assert.equal(fs.readFileSync(target, 'utf8'), contents);
});

test('playlist IPC accepts only authorised locations, rechecks the hub and handles player failures privately', async t => {
  const { root, support } = fixture(t);
  const saved = { ...GLOBALS };
  t.after(() => {
    Object.assign(GLOBALS, saved);
    temporaryPlaylists.cleanupOnExit();
  });
  const item = { ...NewImageElement(), cleanName: 'Video\nTitle', fileName: 'private.mp4', hash: 'synthetic' };
  const media = path.join(root, item.fileName);
  const catalogue = path.join(root, 'fixture.scaena');
  fs.writeFileSync(media, 'synthetic');
  fs.writeFileSync(catalogue, '{}');
  Object.assign(GLOBALS, {
    settingsPath: support, currentlyOpenVhaFile: catalogue, selectedSourceFolders: { 0: { path: root } },
    authorizedSourceFolderPaths: new Set([root]), authorizedSourceFolderRealPaths: new Map([[root, fs.realpathSync.native(root)]]),
    authorizedCatalogueMediaLocations: buildCatalogueMediaLocationAuthority([item]),
  });

  const opened: string[] = [];
  const shell = {
    async openPath(file: string) {
      opened.push(fs.readFileSync(file, 'utf8'));
      return 'Native error including ' + file;
    },
  };
  const player = Object.assign(new EventEmitter(), { unref() { /* No actual player is launched. */ } });
  const modules = require('node:module');
  const load = modules._load;
  const stub = t.mock.method(modules, '_load', function(request: string, ...args: unknown[]) {
    if (request === 'child_process') { return { spawn: () => player }; }
    return request === 'electron' ? { shell } : load.call(this, request, ...args);
  });
  const { setUpIpcMessages } = require('./main-ipc.ts') as typeof MainIpc;
  stub.mock.restore();
  const warnings = t.mock.method(console, 'warn', () => undefined);
  const send = t.mock.fn();
  const sender = { send, isDestroyed: () => false };
  type Listener = (event: object, items: unknown[]) => void;
  let play: Listener;
  setUpIpcMessages({
    on: (name: string, listener: Listener) => { if (name === 'please-create-playlist') { play = listener; } },
    handle: () => undefined,
  }, undefined, root, {}, () => true);
  assert.ok(play);
  const create = t.mock.method(temporaryPlaylists, 'create');
  play({ sender }, [{ ...item, hash: 'forged' }]);
  play({ sender }, [{ ...item, cleanName: 'Invalid\0entry' }]);
  assert.equal(create.mock.callCount(), 0);

  play({ sender }, [item]);
  GLOBALS.catalogueSessionGeneration++;
  await create.mock.calls[0].result;
  assert.deepEqual(opened, []);
  assert.deepEqual(fs.readdirSync(support), []);

  play({ sender }, [item]);
  GLOBALS.authorizedCatalogueMediaLocations.clear();
  await create.mock.calls[1].result;
  assert.deepEqual(opened, []);
  assert.deepEqual(fs.readdirSync(support), []);

  GLOBALS.authorizedCatalogueMediaLocations = buildCatalogueMediaLocationAuthority([item]);
  play({ sender }, [item]);
  await create.mock.calls[2].result;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(opened, ['[playlist]\nNumberOfEntries=1\nFile1=' + fs.realpathSync.native(media) + '\nTitle1=Video Title\n']);
  assert.deepEqual(fs.readdirSync(support), []);
  assert.deepEqual(send.mock.calls.map(call => call.arguments), [['file-not-found'], ['file-not-found']]);
  assert.equal(warnings.mock.callCount(), 2);
  GLOBALS.preferredVideoPlayer = path.join(root, 'synthetic-player');
  const errors = t.mock.method(console, 'error', () => undefined);
  play({ sender }, [item]);
  await create.mock.calls[3].result;
  assert.equal(player.listenerCount('exit'), 0, 'ordinary players may exit after starting playback');
  assert.equal(fs.readdirSync(support).length, 1);
  sender.isDestroyed = () => true;
  player.emit('error', new Error('failed to spawn'));
  assert.equal(errors.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 2);
  assert.deepEqual(fs.readdirSync(support), []);
  if (process.platform === 'darwin') {
    // The system launcher can start but fail to find the preferred application.
    sender.isDestroyed = () => false;
    GLOBALS.preferredVideoPlayer = path.join(root, 'synthetic-player.app');
    play({ sender }, [item]);
    await create.mock.calls[4].result;
    assert.equal(fs.readdirSync(support).length, 1);
    player.emit('exit', 1);
    assert.deepEqual(fs.readdirSync(support), []);
    assert.equal(send.mock.callCount(), 3);
    player.emit('error', new Error('duplicate failure'));
    assert.equal(send.mock.callCount(), 3);
    assert.equal(errors.mock.callCount(), 2);

    play({ sender }, [item]);
    const accepted = await create.mock.calls[5].result;
    player.emit('exit', 0);
    assert.ok(fs.existsSync(accepted.filePath), 'keep the playlist available for the player');
    assert.equal(send.mock.callCount(), 3);
    accepted.remove();
  }
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls.map(call => call.arguments)), /Native error|private\.mp4|theatrum-playlist-/);
});
