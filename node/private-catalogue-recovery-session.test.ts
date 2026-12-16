import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { NewImageElement, type FinalObject } from '../interfaces/final-object.interface';
import { PrivateHubSession, isPrivateHubCatalogueRecoveryCancelled,
  type PrivateHubSessionOptions, type PrivateHubCatalogueRecoveryLifetime } from './private-hub-session';
import { PrivateHubStore, isPrivateHubStoreCleanupFailure } from './private-hub-store';
import { PRIVATE_HUB_LOCK_FILE } from './private-hub-lock';
import { writePrivateHubCatalogue } from './private-hub-catalogue';
import { convertCatalogueToPrivateHub } from './private-hub-conversion';

const password = 'Synthetic catalogue opening password';
const canary = 'SYNTHETIC-RECOVERY-OPENING-NOTES';
const generic = { message: 'The private hub session is unavailable.' };
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
async function fingerprint(directory: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of (await fs.readdir(directory)).sort()) {
    result[name] = createHash('sha256').update(await fs.readFile(path.join(directory, name))).digest('hex');
  }
  return result;
}
async function fixture(t: TestContext, options: PrivateHubSessionOptions = {}, settings: {
  healthy?: boolean; activation?: boolean; corrupt?: 'authentication' | 'hash'; protection?: string;
} = {}) {
  const temporary = path.resolve(__dirname, '../tmp');
  await fs.mkdir(temporary, { recursive: true });
  const root = await fs.mkdtemp(path.join(temporary, 'private-catalogue-opening-'));
  const directory = path.join(root, 'hub');
  const created = await PrivateHubStore.create(directory, password);
  const catalogue: FinalObject = { hubName: 'Synthetic opening hub', version: 3, addTags: [], removeTags: [], numOfFolders: 1,
    images: [{ ...NewImageElement(), hash: 'synthetic', fileName: 'synthetic.mp4', screens: 0, notes: canary },
      { ...NewImageElement(), hash: 'deleted', fileName: 'deleted.mp4', deleted: true },
      { ...NewImageElement(), hash: 'folder', cleanName: '*FOLDER*' }],
    inputDirs: { 0: { path: path.join(root, 'unused-source'), watch: false } },
    screenshotSettings: { clipHeight: 144, clipSnippetLength: 1, clipSnippets: 0, fixed: true, height: 144, n: 3 } };
  await writePrivateHubCatalogue(created, catalogue);
  const [primaryName] = (await fs.readdir(directory)).filter(name => name.endsWith('.sealed'));
  const primary = path.join(directory, primaryName);
  if (!settings.healthy) {
    const damaged = settings.corrupt === 'hash' ? JSON.stringify({ ...catalogue,
      images: [{ ...catalogue.images[0], hash: '../invalid' }] }) : 'SYNTHETIC invalid catalogue';
    const bytes = Buffer.from(damaged);
    try { await created.writeRecord('catalogue', bytes); } finally { bytes.fill(0); }
    if (settings.corrupt === 'authentication') { await fs.writeFile(primary, 'SYNTHETIC raw damaged primary'); }
  }
  if (settings.activation !== false) {
    const bytes = Buffer.from(JSON.stringify({ format: 'theatrum-private-hub-activation', version: 1, hubId: created.hubId }));
    try { await created.writeNewRecord('session:activation', bytes); } finally { bytes.fill(0); }
  }
  if (settings.protection !== undefined) {
    const bytes = Buffer.from(settings.protection);
    try { await created.writeRecord('settings:protection', bytes); } finally { bytes.fill(0); }
  }
  await created.lock();
  const session = new PrivateHubSession(options);
  let cleanupFailure: Error | undefined;
  t.after(async () => {
    if (cleanupFailure) { await assert.rejects(session.close(), error => error === cleanupFailure); }
    else { await session.close(); }
    await fs.rm(root, { recursive: true, force: true });
  });
  return { root, directory, primary, session, catalogue,
    expectCleanupFailure(error: Error) { cleanupFailure = error; } };
}

test('a healthy activated hub opens its current catalogue without recovery UI or writes', async t => {
  let confirmations = 0;
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { confirmations++; return true; } }, { healthy: true });
  const before = await fingerprint(f.directory);
  const opened = await f.session.unlock(f.directory, password);
  assert.deepEqual(opened.catalogue, f.catalogue);
  assert.equal(f.session.isCurrent(opened.generation), true);
  assert.equal(confirmations, 0);
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('healthy opening reads and parses the authenticated catalogue once, while later catalogue reads remain fresh', async t => {
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { throw new Error('Must not prompt'); } }, { healthy: true });
  const nativeOpen = fs.open;
  const parse = JSON.parse;
  let reads = 0;
  let parses = 0;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof nativeOpen>) => {
    if (args[0] === f.primary) { reads++; }
    return nativeOpen(...args);
  });
  t.mock.method(JSON, 'parse', (text: string, reviver?: Parameters<typeof parse>[1]) => {
    const value = parse(text, reviver);
    if (value?.hubName === f.catalogue.hubName && Array.isArray(value.images)) { parses++; }
    return value;
  });
  const opened = await f.session.unlock(f.directory, password);
  assert.deepEqual(opened.catalogue, f.catalogue);
  assert.equal(reads, 1); assert.equal(parses, 1);
  const updated = { ...f.catalogue, images: f.catalogue.images.map(image => ({ ...image, notes: 'Synthetic updated notes' })) };
  await f.session.writeCatalogue(opened.generation, updated);
  assert.deepEqual(await f.session.readCatalogue(opened.generation), updated,
    'the gallery-facing reader does not reuse the opening projection');
  assert.equal(opened.catalogue.images[0].notes, canary, 'later reads do not mutate the opening object');
});

test('closing after a healthy recovery transaction finishes cannot publish its captured catalogue', async t => {
  const f = await fixture(t, { confirmCatalogueRecovery: async () => true }, { healthy: true });
  const entered = deferred(); const release = deferred();
  const recover = PrivateHubStore.prototype.recoverRecordWithReview;
  t.mock.method(PrivateHubStore.prototype, 'recoverRecordWithReview', async function (
    this: PrivateHubStore, ...args: Parameters<typeof recover>
  ) {
    const result = await recover.apply(this, args);
    entered.resolve(); await release.promise; return result;
  });
  const rejected = assert.rejects(f.session.unlock(f.directory, password), generic);
  await entered.promise;
  const closing = f.session.close();
  await rejected;
  release.resolve(); await closing;
  assert.equal(f.session.status.state, 'idle');
});

test('a real primary descriptor cleanup failure cannot expose a healthy captured catalogue', async t => {
  const f = await fixture(t, { confirmCatalogueRecovery: async () => true }, { healthy: true });
  const nativeOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof nativeOpen>) => {
    const handle = await nativeOpen(...args);
    if (args[0] === f.primary) {
      const close = handle.close.bind(handle);
      t.mock.method(handle, 'close', async () => { await close(); throw new Error('Synthetic primary close failure'); });
    }
    return handle;
  });
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  assert.equal(f.session.status.state, 'locked');
  await assert.rejects(f.session.lock(), error => {
    assert.ok(isPrivateHubStoreCleanupFailure(error)); f.expectCleanupFailure(error); return true;
  });
});

for (const corrupt of [undefined, 'authentication', 'hash'] as const) {
  test(`password opening offers a count-only review for ${corrupt ?? 'schema'} damage and then opens the backup`, async t => {
    let confirmations = 0;
    let lifetime!: Readonly<PrivateHubCatalogueRecoveryLifetime>;
    const f = await fixture(t, { confirmCatalogueRecovery: async (review, authority) => {
      confirmations++;
      assert.deepEqual(review, { videoCount: 1 }); assert.equal(Object.isFrozen(review), true);
      assert.equal(Object.isFrozen(authority), true); assert.deepEqual(Object.keys(authority).sort(), ['isCurrent', 'signal']);
      assert.equal(authority.signal.aborted, false); assert.equal(authority.isCurrent(), true);
      assert.equal(f.session.status.state, 'unlocking');
      assert.equal(f.session.isCurrent(f.session.status.generation), false);
      lifetime = authority; return true;
    } }, { corrupt });
    const before = await fingerprint(f.directory);
    const opened = await f.session.unlock(f.directory, password);
    assert.deepEqual(opened.catalogue, f.catalogue);
    assert.equal(confirmations, 1);
    const after = await fingerprint(f.directory);
    const name = path.basename(f.primary);
    assert.equal(after[name], before[name + '.bak']); assert.equal(after[name + '.bak'], before[name + '.bak']);
    assert.equal(Object.keys(after).filter(value => value.endsWith('.recovery')).length, 1);
    assert.equal(lifetime.isCurrent(), false, 'opening authority expires before gallery authority is issued');
    await f.session.lock();
    assert.equal((await f.session.unlock(f.directory, password)).catalogue.images[0].notes, canary);
    assert.equal(confirmations, 1, 'restored healthy primary does not prompt on reopening');
  });
}

for (const response of [false, undefined, 1]) {
  test(`declining recovery with ${String(response)} gives branded cancellation and leaves all bytes unchanged`, async t => {
    const f = await fixture(t, { confirmCatalogueRecovery: async () => response as boolean });
    const before = await fingerprint(f.directory);
    await assert.rejects(f.session.unlock(f.directory, password), isPrivateHubCatalogueRecoveryCancelled);
    assert.equal(f.session.status.state, 'locked');
    await f.session.close();
    assert.equal(f.session.status.state, 'idle');
    assert.deepEqual(await fingerprint(f.directory), before);
    assert.equal(isPrivateHubCatalogueRecoveryCancelled(new Error('Private hub catalogue recovery was cancelled.')), false);
  });
}

test('declining recovery revokes immediately but waits for confirmed storage disposal before returning cancellation', async t => {
  const closing = deferred(); const release = deferred();
  const f = await fixture(t, { confirmCatalogueRecovery: async () => false });
  const nativeOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof nativeOpen>) => {
    const handle = await nativeOpen(...args);
    if (args[0] === path.join(f.directory, PRIVATE_HUB_LOCK_FILE)) {
      const close = handle.close.bind(handle);
      t.mock.method(handle, 'close', async () => { await close(); closing.resolve(); await release.promise; });
    }
    return handle;
  });
  let settled = false;
  const rejected = assert.rejects(f.session.unlock(f.directory, password), isPrivateHubCatalogueRecoveryCancelled)
    .then(() => { settled = true; });
  await closing.promise;
  assert.equal(f.session.status.state, 'locked'); assert.equal(settled, false);
  release.resolve(); await rejected;
});

test('failed storage cleanup overrides clean recovery cancellation and remains quarantined', async t => {
  const f = await fixture(t, { confirmCatalogueRecovery: async () => false });
  const nativeOpen = fs.open;
  t.mock.method(fs, 'open', async (...args: Parameters<typeof nativeOpen>) => {
    const handle = await nativeOpen(...args);
    if (args[0] === path.join(f.directory, PRIVATE_HUB_LOCK_FILE)) {
      const close = handle.close.bind(handle);
      t.mock.method(handle, 'close', async () => { await close(); throw new Error('Synthetic disposal failure'); });
    }
    return handle;
  });
  await assert.rejects(f.session.unlock(f.directory, password), error => {
    assert.equal(isPrivateHubCatalogueRecoveryCancelled(error), false);
    assert.equal((error as Error).message, generic.message); return true;
  });
  await assert.rejects(f.session.lock(), error => {
    assert.ok(isPrivateHubStoreCleanupFailure(error)); f.expectCleanupFailure(error); return true;
  });
});

test('missing primary catalogue can be explicitly restored without a damaged-file archive', async t => {
  let confirmations = 0;
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { confirmations++; return true; } });
  await fs.unlink(f.primary);
  const opened = await f.session.unlock(f.directory, password);
  assert.deepEqual(opened.catalogue, f.catalogue); assert.equal(confirmations, 1);
  assert.equal((await fs.readdir(f.directory)).some(name => name.endsWith('.recovery')), false);
});

test('wrong password never reaches recovery review or changes encrypted files', async t => {
  let confirmations = 0;
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { confirmations++; return true; } });
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlock(f.directory, 'Incorrect synthetic password'), generic);
  await f.session.close(); assert.equal(confirmations, 0);
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('a damaged hub without prior activation cannot bypass conversion verification through recovery', async t => {
  let confirmations = 0;
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { confirmations++; return true; } }, { activation: false });
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await f.session.close(); assert.equal(confirmations, 0);
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('first activation verifies an actual conversion and does not call reviewed recovery', async t => {
  const f = await fixture(t, {}, { healthy: true });
  const source = path.join(f.root, 'synthetic.scaena');
  const converted = path.join(f.root, 'converted');
  await fs.writeFile(source, JSON.stringify(f.catalogue));
  for (const folder of ['thumbnails', 'filmstrips']) {
    const previews = path.join(f.root, `vha-${f.catalogue.hubName}`, folder);
    await fs.mkdir(previews, { recursive: true });
    for (const image of f.catalogue.images) { await fs.writeFile(path.join(previews, image.hash + '.jpg'), 'Synthetic preview'); }
  }
  await convertCatalogueToPrivateHub({ cataloguePath: source, destinationDirectory: converted,
    password, assertSourceQuiescent: () => undefined });
  const session = new PrivateHubSession({ confirmCatalogueRecovery: async () => { throw new Error('Must not prompt'); } });
  const recovery = t.mock.method(PrivateHubStore.prototype, 'recoverRecordWithReview', async () => { throw new Error('Must not recover'); });
  try { assert.deepEqual((await session.unlock(converted, password)).catalogue, f.catalogue); }
  finally { await session.close(); }
  assert.equal(recovery.mock.callCount(), 0);
});

test('invalid current protection prevents recovery instead of reverting to older policy', async t => {
  let confirmations = 0;
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { confirmations++; return true; } },
    { protection: '{"version":2,"autoLockMinutes":0}' });
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await f.session.close(); assert.equal(confirmations, 0);
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('without a main-owned callback damaged catalogues remain unavailable without implicit recovery', async t => {
  const f = await fixture(t);
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await f.session.close(); assert.deepEqual(await fingerprint(f.directory), before);
});

test('Touch ID opening never offers catalogue recovery even when a callback is installed', async t => {
  let confirmations = 0;
  const f = await fixture(t, { touchId: {} as any,
    confirmCatalogueRecovery: async () => { confirmations++; return true; } });
  t.mock.method(PrivateHubStore, 'openWithTouchId', async () => PrivateHubStore.open(f.directory, password));
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlockWithTouchId(f.directory), generic);
  await f.session.close(); assert.equal(confirmations, 0);
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('locking during native confirmation revokes immediately and drains the callback before completing', async t => {
  const entered = deferred(); const release = deferred<boolean>();
  let lifetime!: Readonly<PrivateHubCatalogueRecoveryLifetime>;
  const f = await fixture(t, { confirmCatalogueRecovery: async (_review, authority) => {
    lifetime = authority; entered.resolve(); return release.promise;
  } });
  const before = await fingerprint(f.directory);
  const rejected = assert.rejects(f.session.unlock(f.directory, password), generic);
  await entered.promise;
  let drained = false;
  const locking = f.session.lock().then(() => { drained = true; });
  assert.equal(f.session.status.state, 'locked'); assert.equal(lifetime.signal.aborted, true); assert.equal(lifetime.isCurrent(), false);
  await rejected; assert.equal(drained, false);
  release.resolve(true); await locking; assert.equal(drained, true);
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('synchronous close from confirmation cannot publish despite a later affirmative response', async t => {
  let closing!: Promise<void>;
  const f = await fixture(t, { confirmCatalogueRecovery: async (_review, lifetime) => {
    closing = f.session.close(); assert.equal(lifetime.isCurrent(), false); return true;
  } });
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await closing;
  assert.deepEqual(await fingerprint(f.directory), before);
});

for (const classifier of ['missing', 'uncertain', 'throws'] as const) {
  test(`callback cleanup uncertainty with ${classifier} classifier survives repeated lock and close`, async t => {
    const failure = new Error('Synthetic uncertain native cleanup');
    const classify = classifier === 'missing' ? undefined : classifier === 'uncertain' ? () => true
      : () => { throw new Error('Synthetic classifier failure'); };
    const f = await fixture(t, { confirmCatalogueRecovery: async () => { throw failure; },
      isCatalogueRecoveryCleanupFailure: classify });
    f.expectCleanupFailure(failure);
    const before = await fingerprint(f.directory);
    await assert.rejects(f.session.unlock(f.directory, password), generic);
    await assert.rejects(f.session.lock(), error => error === failure);
    await assert.rejects(f.session.close(), error => error === failure);
    await assert.rejects(f.session.unlock(f.directory, password), generic);
    assert.deepEqual(await fingerprint(f.directory), before);
  });
}

test('late native cleanup failure after external cancellation remains sticky after the public unlock rejects', async t => {
  const entered = deferred(); const release = deferred(); const failure = new Error('Synthetic late native cleanup');
  const f = await fixture(t, { confirmCatalogueRecovery: async () => {
    entered.resolve(); await release.promise; throw failure;
  }, isCatalogueRecoveryCleanupFailure: error => error === failure });
  f.expectCleanupFailure(failure);
  const rejected = assert.rejects(f.session.unlock(f.directory, password), generic);
  await entered.promise;
  const locking = assert.rejects(f.session.lock(), error => error === failure);
  await rejected;
  release.resolve(); await locking;
  await assert.rejects(f.session.close(), error => error === failure);
});

test('a callback failure explicitly proven disposed rejects safely without permanently quarantining the session', async t => {
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { throw new Error('Synthetic disposed confirmation'); },
    isCatalogueRecoveryCleanupFailure: () => false });
  const before = await fingerprint(f.directory);
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await f.session.close(); assert.equal(f.session.status.state, 'idle');
  assert.deepEqual(await fingerprint(f.directory), before);
});

test('storage failure during eligibility is not swallowed by a second catalogue read or recovery retry', async t => {
  let confirmations = 0;
  const f = await fixture(t, { confirmCatalogueRecovery: async () => { confirmations++; return true; } });
  const recover = t.mock.method(PrivateHubStore.prototype, 'recoverRecordWithReview', async () => { throw new Error('Synthetic storage failure'); });
  const read = PrivateHubStore.prototype.readRecord;
  let catalogueReads = 0;
  t.mock.method(PrivateHubStore.prototype, 'readRecord', function (this: PrivateHubStore, record: string, maximum?: number) {
    if (record === 'catalogue') { catalogueReads++; }
    return read.call(this, record, maximum);
  });
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await f.session.close(); assert.equal(confirmations, 0); assert.equal(catalogueReads, 0); assert.equal(recover.mock.callCount(), 1);
});

test('the restored catalogue is reread and validated before gallery authority becomes current', async t => {
  const f = await fixture(t, { confirmCatalogueRecovery: async () => true });
  const before = await fingerprint(f.directory);
  const read = PrivateHubStore.prototype.readRecord;
  let catalogueReads = 0;
  t.mock.method(PrivateHubStore.prototype, 'readRecord', function (this: PrivateHubStore, record: string, maximum?: number) {
    if (record === 'catalogue') { catalogueReads++; return Promise.reject(new Error('Synthetic post-recovery read failure')); }
    return read.call(this, record, maximum);
  });
  await assert.rejects(f.session.unlock(f.directory, password), generic);
  await f.session.close(); assert.equal(catalogueReads, 1);
  const after = await fingerprint(f.directory);
  assert.equal(after[path.basename(f.primary)], before[path.basename(f.primary) + '.bak']);
  assert.equal(f.session.status.state, 'idle');
});
