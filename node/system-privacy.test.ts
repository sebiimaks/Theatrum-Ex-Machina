import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { supportsSystemPrivacy } from '../interfaces/system-privacy';
import { SystemPrivacy } from './system-privacy';

const off = { systemRecentDocuments: false, systemThumbnailFallback: false, unsaved: null };
const on = { systemRecentDocuments: true, systemThumbnailFallback: true };

function fixture(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'system-privacy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'system-privacy.json');
  const load = (platform = 'darwin') => {
    const privacy = new SystemPrivacy(platform);
    privacy.load(directory);
    return privacy;
  };
  return { directory, file, load };
}

test('system integrations require explicit opt-in, independent of ordinary settings and migration', async t => {
  const { directory, file, load } = fixture(t);
  fs.writeFileSync(path.join(directory, 'settings.json'), JSON.stringify({ appState: on, ...on }));
  const privacy = load();
  assert.deepEqual(await privacy.read(), off);
  assert.ok(!fs.existsSync(file));
  const add = t.mock.fn();
  const native = t.mock.fn(async () => 'private preview');
  privacy.recordCatalogue('one.scaena', add);
  await assert.rejects(privacy.requestThumbnail(native), /off/);
  assert.equal(add.mock.callCount(), 0);
  assert.equal(native.mock.callCount(), 0);
  for (const invalid of ['{}', '!', ' '.repeat(1025) + JSON.stringify(on),
    JSON.stringify({ ...on, path: 'unexpected' }), JSON.stringify({ ...on, systemRecentDocuments: 1 }),
    JSON.stringify({ ...on, systemThumbnailFallback: 'true' })]) {
    fs.writeFileSync(file, invalid);
    assert.deepEqual(await load().read(), off);
  }
  fs.renameSync(file, file + '.target');
  fs.writeFileSync(file + '.target', JSON.stringify(on));
  fs.symlinkSync(file + '.target', file);
  assert.deepEqual(await load().read(), off);
});

test('independent choices are durable before acknowledgement and affect only subsequent requests', async t => {
  const { file, load } = fixture(t);
  const privacy = load('win32');
  const recent: string[] = [];
  const add = (name: string) => recent.push(name);
  const thumbnail = t.mock.fn(async () => 'preview');
  const pending = privacy.update('systemRecentDocuments', true);
  privacy.recordCatalogue('before.scaena', add);
  assert.equal(await privacy.update('systemThumbnailFallback', true), null);
  const first = await pending;
  assert.deepEqual(first, { ...off, systemRecentDocuments: true });
  assert.deepEqual(await load().read(), first);
  if (process.getuid) { assert.equal(fs.statSync(file).mode & 0o777, 0o600); }
  privacy.recordCatalogue('after.scaena', add);
  await assert.rejects(privacy.requestThumbnail(thumbnail));
  assert.equal(thumbnail.mock.callCount(), 0);
  assert.deepEqual(await privacy.update('systemThumbnailFallback', true), { ...on, unsaved: null });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), on);
  assert.equal(await privacy.requestThumbnail(thumbnail), 'preview');
  const disable = privacy.update('systemRecentDocuments', false);
  privacy.recordCatalogue('later.scaena', add);
  const current = await privacy.read();
  assert.deepEqual(await disable, current);
  assert.deepEqual(current, { ...off, systemThumbnailFallback: true });
  assert.deepEqual(await load().read(), current);
  assert.deepEqual(recent, ['after.scaena']);
  assert.equal(thumbnail.mock.callCount(), 1);
});

test('a late native reply is discarded when fallback is disabled, even after re-enabling', async t => {
  const { load } = fixture(t);
  const privacy = load();
  await privacy.update('systemThumbnailFallback', true);
  let finish: (value: string) => void;
  const reply = privacy.requestThumbnail(() => new Promise<string>(resolve => { finish = resolve; }));
  const disabling = privacy.update('systemThumbnailFallback', false);
  const native = t.mock.fn(async () => 'new');
  await assert.rejects(privacy.requestThumbnail(native));
  assert.equal(native.mock.callCount(), 0);
  await disabling;
  await privacy.update('systemThumbnailFallback', true);
  finish('old');
  await assert.rejects(reply, /disabled/);
  assert.equal(await privacy.requestThumbnail(native), 'new');
});

test('failed saves grant no new access and failed opt-outs remain effective until retried', async t => {
  const { directory, load } = fixture(t);
  const privacy = load();
  await privacy.update('systemRecentDocuments', true);
  const open = fs.promises.open;
  const blocked = t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    if (String(args[0]).startsWith(directory)) { throw new Error('private path ' + directory); }
    return open(...args);
  });
  assert.equal(await privacy.update('systemThumbnailFallback', true), null);
  await assert.rejects(privacy.requestThumbnail(async () => 'unexpected'));
  assert.deepEqual(await privacy.update('systemRecentDocuments', false), { ...off, unsaved: 'systemRecentDocuments' });
  const add = t.mock.fn();
  privacy.recordCatalogue('private.scaena', add);
  assert.equal(add.mock.callCount(), 0);
  blocked.mock.restore();
  assert.deepEqual(await privacy.update('systemRecentDocuments', false), off);
  assert.deepEqual(await load().read(), off);
});

test('unsupported platforms and invalid requests cannot turn on native integrations', async t => {
  const { load, file } = fixture(t);
  const privacy = load();
  for (const key of ['__proto__', 'unknown', 1, null]) {
    assert.equal(await privacy.update(key, true), null);
  }
  assert.equal(await privacy.update('systemRecentDocuments', 'true'), null);
  assert.deepEqual(await privacy.read(), off);
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(file, JSON.stringify(on));
  assert.ok(supportsSystemPrivacy('darwin') && supportsSystemPrivacy('win32'));
  assert.equal(supportsSystemPrivacy('linux'), false);
  const linux = load('linux');
  assert.deepEqual(await linux.read(), off);
  assert.equal(await linux.update('systemRecentDocuments', true), null);
});
