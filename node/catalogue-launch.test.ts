import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { posix as path } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import * as ts from 'typescript';

import { isCataloguePickerFilePath } from '../interfaces/catalogue-file';
import { linuxCataloguePaths } from './catalogue-launch';
import { CatalogueOpenQueue } from './catalogue-open-queue';
import { normalizeAbsolutePath } from './local-operation-safety';

// Run the actual primary/secondary handlers, authorisation and startup dispatch
// against a synthetic filesystem. Do not open a desktop window or user settings.
const main = readFileSync('main.ts', 'utf8');
function section(start: string, end: string): string {
  const first = main.indexOf(start);
  const last = main.indexOf(end, first + 1);
  assert.ok(first >= 0 && last > first, `Missing startup code between "${start}" and "${end}"`);
  return main.slice(first, last);
}
const code = ts.transpileModule([
  section('let rendererStartupComplete', 'interface CatalogueOpenResult'),
  section('function dispatchNextCatalogueOpenRequest(', 'function catalogueOpenFailureSuffix('),
  section('function rememberCataloguePath(', 'function rememberUserSelectedFilePath('),
  section('let win', 'function isAllowedRendererUrl('),
  section("trustedIpcOn('just-started'", "trustedIpcOn('renderer-startup-complete'"),
  'win = { setBounds() {}, isDestroyed: () => false, isMinimized: () => false, focus() {} };',
].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const first = path.resolve('/synthetic', 'Héllo #1+%.scaena');
const second = path.resolve('/synthetic', 'A ? B.vha2');
const third = path.resolve('/synthetic', '%20 literal.SCAENA');
const url = (file: string) => pathToFileURL(file, { windows: false }).href;
const executable = path.resolve('/synthetic', 'app');

function launch(args: string[], primary = true) {
  let lockData: unknown;
  let quit = false;
  const app = Object.assign(new EventEmitter(), {
    getLocale: () => 'en',
    isPackaged: true,
    quit: () => { quit = true; },
    requestSingleInstanceLock: (data: unknown) => { lockData = data; return primary; },
  });
  const ipc = new EventEmitter();
  const grants: string[] = [];
  const opened: string[] = [];
  const events: string[] = [];
  const pending: boolean[] = [];
  const restored: string[] = [];
  const event = { sender: {
    id: 1, isDestroyed: () => false,
    send: (channel: string, payload: unknown, _locale: string, hasPending: boolean) => {
      events.push(channel);
      if (channel === 'open-catalogue-from-system') {
        assert.ok(typeof payload === 'string');
        opened.push(payload);
      }
      if (channel === 'settings-returning') {
        pending.push(hasPending);
        restored.push((payload as { appState: { currentVhaFile: string } }).appState.currentVhaFile);
      }
    },
  } };
  let saved = '{}';
  const links = new Map<string, string>();
  const files = new Set([first, second, third]);
  runInNewContext(code, {
    app, CatalogueOpenQueue, path, isCataloguePickerFilePath,
    // The host normalizer may use Windows separators. Model Linux in this VM.
    normalizeAbsolutePath: (value: string, label: string) => {
      normalizeAbsolutePath(value, label);
      return path.normalize(value);
    },
    GLOBALS: { settingsPath: 'synthetic', authorizedCataloguePaths: new Set([first]) },
    fs: {
      realpathSync: { native: (file: string) => links.get(file) ?? file },
      statSync: (file: string) => ({ isFile: () => files.has(file) }),
      readFile: (_file: string, callback: (err: unknown, data: string) => void) => callback(!saved, saved),
    },
    process: { argv: [executable, ...args], platform: 'linux' },
    protocol: { registerSchemesAsPrivileged() {} }, THEATRUM_APP_PROTOCOL: 'theatrum',
    packagedSmokeTest: false, pathToPortableApp: true, systemPrivacy: { load() {} },
    screenWidth: 500, screenHeight: 500,
    trustedIpcOn: ipc.on.bind(ipc),
    rememberCataloguePathAuthorization: (_settings: string, file: string) => grants.push(file),
    linuxCataloguePaths,
  });
  return {
    grants, opened, events, pending, restored, links, files, quit, lockData,
    ready(data = JSON.stringify({ appState: { currentVhaFile: first } })) {
      saved = data;
      ipc.emit('just-started', event);
    },
    again(more: string[], data?: unknown) {
      app.emit('second-instance', {}, [executable, ...more], '', data);
    },
    consume() { ipc.emit('catalogue-open-request-consumed', event); },
  };
}

test('Linux cold launch queues all local selections once and waits for each acknowledgement', () => {
  const instance = launch(['--flag', url(first), second, '--', url(third)]);
  assert.deepEqual(instance.grants, [first, second, third]);
  assert.deepEqual(instance.opened, []);
  instance.ready();
  assert.deepEqual(instance.pending, [true]);
  assert.deepEqual(instance.restored, ['']);
  assert.deepEqual(instance.opened, [first]);
  instance.consume();
  assert.deepEqual(instance.opened, [first, second]);
  instance.consume();
  instance.consume();
  assert.deepEqual(instance.opened, [first, second, third]);
});

test('a secondary launch leaves grants to the primary and preserves order despite Chromium flags', () => {
  const secondary = launch([first, url(second)], false);
  assert.equal(secondary.quit, true);
  assert.deepEqual(secondary.grants, []);
  const primary = launch([]);
  primary.ready();
  assert.deepEqual(primary.pending, [false]);
  primary.again([url(second), first, '--original-process-start-time=1'], secondary.lockData);
  assert.deepEqual(primary.grants, [first, second]);
  assert.deepEqual(primary.opened, [first]);
  primary.consume();
  assert.deepEqual(primary.opened, [first, second]);
});

test('ordering hints alone grant no files and malformed selections do not block later ones', () => {
  const instance = launch([]);
  instance.ready();
  instance.again([], { catalogueOrder: [third] });
  instance.again([url(second)], { catalogueOrder: [third, second, second] });
  instance.again([url(first)], { catalogueOrder: 'ignored' });
  assert.deepEqual(instance.grants, [second, first]);
  instance.consume();
  assert.deepEqual(instance.opened, [second, first]);
});

test('missing or corrupt settings do not obscure a queued selection with the wizard', () => {
  for (const data of ['', 'not json']) {
    const instance = launch([]);
    instance.again([url(first)]);
    instance.ready(data);
    assert.deepEqual(instance.events, ['set-language-based-off-system-locale', 'open-catalogue-from-system']);
    assert.deepEqual(instance.opened, [first]);
  }
});

test('local URLs decode once while ordinary paths retain their literal characters', () => {
  assert.deepEqual(linuxCataloguePaths([
    'file:/one%20space.scaena',
    'FiLe://LOCALHOST/%E2%82%AC%23%3F%25%2B.vha2',
    'file:///literal%2520.scaena',
    '/full/A ? B#%20+.scaena',
    '/full/also.json',
    'file:///one%20space.scaena',
  ]), ['/one space.scaena', '/€#?%+.vha2', '/literal%20.scaena', '/full/A ? B#%20+.scaena', '/full/also.json']);
});

test('remote, ambiguous and malformed URLs are skipped without reinterpreting them as paths', () => {
  const inputs = [
    'file:relative.scaena', 'file://nas/share/file.scaena', 'file:////host/path.scaena',
    'file://localhost//host/share.scaena', '//host/share.scaena', 'file://user@localhost/name.scaena',
    'file:///bad%2Fpath.scaena', 'file:///bad%.scaena', 'file:///bad%FF.scaena',
    'file:///bad%00.scaena', 'file:///bad\\slash.scaena', 'file:///bad\nline.scaena',
    'file:///bad.scaena\0', 'file:///bad.scaena\u0007',
    'file:///bad.scaena?query', 'file:///bad.scaena#fragment', 'file:///bad.scaena ',
    'https://example.invalid/hub.scaena', 'theatrum://app/hub.scaena', 'smb://nas/hub.scaena',
    '--debug', '--switch=/path.scaena', '../file.scaena', 'file:///clip.mp4', '/file.scaena.bak',
  ];
  assert.deepEqual(linuxCataloguePaths([...inputs, '/after.scaena']), ['/after.scaena']);
});

test('only regular files with supported canonical targets are authorised, even on relaunch', () => {
  const instance = launch([]);
  const unsafe = path.resolve('/synthetic', 'link.scaena');
  const folder = path.resolve('/synthetic', 'folder.scaena');
  const target = path.resolve('/synthetic', 'not-a-catalogue.mp4');
  instance.files.add(target);
  instance.links.set(unsafe, target);
  instance.again([url(unsafe), folder, url(first), first, url(second)]);
  instance.ready();
  assert.deepEqual(instance.grants, [first, second]);
  assert.deepEqual(instance.opened, [first]);
  instance.consume();
  assert.deepEqual(instance.opened, [first, second]);
});

test('invalid selections do not suppress saved startup or the first-run wizard', () => {
  const instance = launch(['file://remote/other.scaena']);
  instance.ready();
  assert.deepEqual(instance.pending, [false]);
  assert.deepEqual(instance.restored, [first]);
  assert.deepEqual(instance.grants, []);
  const fresh = launch(['--flag', 'relative.scaena']);
  fresh.ready('');
  assert.deepEqual(fresh.events, ['set-language-based-off-system-locale', 'please-open-wizard']);
});
