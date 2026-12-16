/* Read-only synthetic encrypted persistence verification in a separate packaged process. Never shipped. */
'use strict';
const assert = require('node:assert/strict');
const fixturePaths = require('../bin/native-fixture-paths.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { app } = require('electron');

const send = value => new Promise((resolve, reject) => process.send(value, error => error ? reject(error) : resolve()));
let failing = false;
let allowFinalQuit = false;
async function fail(error) {
  if (failing) { return; }
  failing = true;
  // Assertions can include private catalogue values. Emit only this fixture's line number.
  const line = [...(error?.stack ?? '').matchAll(/private-package-memory-verify\.cjs:(\d+):/g)][0]?.[1];
  try { await send({ type: 'failure', line: line ? Number(line) : 0 }); } catch { /* Parent has stopped. */ }
  app.exit(1);
}
process.once('uncaughtException', fail);
process.once('unhandledRejection', fail);
let configuration;
let receiveConfiguration;
const configured = new Promise(resolve => { receiveConfiguration = resolve; });
process.on('message', message => {
  if (message?.type === 'configuration' && !configuration) { configuration = message; receiveConfiguration(); }
});
app.on('window-all-closed', () => undefined);
app.on('will-quit', event => {
  if (!allowFinalQuit) { event.preventDefault(); void fail(new Error('Unexpected verifier quit.')); }
});
app.addRecentDocument = () => { throw new Error('Unexpected OS history write.'); };
app.clearRecentDocuments = () => { throw new Error('Unexpected OS history mutation.'); };

// Fingerprints leave this process as byte arrays, never catalogue strings or opaque filenames.
function normalizedFingerprint(catalogue, count, marker, saves) {
  assert.equal(catalogue.images.length, count);
  const matching = catalogue.images.filter(item => item.hash === 'startup-video-0');
  assert.equal(matching.length, 1);
  assert.equal(matching[0].notes, saves === 0 ? marker : marker + ' saved ' + saves);
  matching[0].notes = marker;
  const bytes = Buffer.from(JSON.stringify(catalogue));
  try { return [...createHash('sha256').update(bytes).digest()]; }
  finally { bytes.fill(0); }
}
async function ciphertextFingerprint(file, directory) {
  assert.equal(path.dirname(file), directory);
  assert.match(path.basename(file), /^[a-f0-9]{64}\.sealed(?:\.bak)?$/);
  assert.equal(fs.realpathSync(file), file);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const before = fs.fstatSync(descriptor);
    assert.equal(before.isFile(), true);
    const hash = createHash('sha256');
    for await (const bytes of fs.createReadStream(file, { fd: descriptor, autoClose: false })) { hash.update(bytes); }
    const after = fs.fstatSync(descriptor);
    for (const field of ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs']) { assert.equal(after[field], before[field]); }
    assert.equal(fs.lstatSync(file).ino, before.ino);
    return [...hash.digest()];
  } finally { fs.closeSync(descriptor); }
}

async function main() {
  const repository = fs.realpathSync(path.resolve(__dirname, '..'));
  const fixture = process.argv.find(value => value.startsWith('--private-package-fixture='))?.slice('--private-package-fixture='.length);
  fixturePaths.requireRepository(repository);
  assert.equal(process.cwd(), repository);
  assert.ok(fixture && path.dirname(fixture) === path.join(repository, 'tmp') && fs.realpathSync(fixture) === fixture);
  const resources = path.join(fixture, 'Private package fixture.app', 'Contents', 'Resources');
  const archive = path.join(resources, 'payload.asar');
  assert.equal(app.isPackaged, true);
  assert.equal(process.resourcesPath, resources);
  const profile = path.join(fixture, 'verify-profile');
  fs.mkdirSync(profile, { recursive: true });
  assert.equal(fs.realpathSync(profile), profile);
  for (const [key, name] of [['appData', 'app-data'], ['userData', 'user-data'], ['sessionData', 'session-data'],
    ['temp', 'temporary'], ['crashDumps', 'crash-dumps'], ['logs', 'logs'], ['downloads', 'downloads']]) {
    const directory = path.join(profile, name);
    fs.mkdirSync(directory, { recursive: true });
    assert.equal(fs.realpathSync(directory), directory);
    app.setPath(key, directory);
  }
  const temporary = path.join(profile, 'temporary');
  process.env.TMPDIR = temporary; process.env.TMP = temporary; process.env.TEMP = temporary;
  const settings = path.join(profile, 'settings'); fs.mkdirSync(settings, { recursive: true });
  assert.equal(fs.realpathSync(settings), settings);
  process.env.PORTABLE_EXECUTABLE_DIR = settings;
  delete process.env.THEATRUM_PACKAGED_SMOKE_TEST;

  await configured;
  const { count, password, marker, expectedSaves } = configuration;
  assert.ok(count === 1000 || count === 100000);
  assert.ok(typeof password === 'string' && password.length >= 12 && password.length <= 1024);
  assert.ok(typeof marker === 'string' && marker.length >= 12 && Buffer.byteLength(marker) <= 256);
  assert.ok(Number.isSafeInteger(expectedSaves) && expectedSaves >= 0 && expectedSaves <= 10);
  await app.whenReady();
  const { PrivateHubStore } = require(path.join(archive, 'node/private-hub-store.js'));
  const { readPrivateHubCatalogue } = require(path.join(archive, 'node/private-hub-catalogue.js'));
  const { parseVhaJson } = require(path.join(archive, 'node/vha-file-persistence.js'));
  const { PrivateHubLease } = require(path.join(archive, 'node/private-hub-lock.js'));
  const encryptedDirectory = path.join(fixture, 'encrypted-hub');
  assert.equal(fs.realpathSync(encryptedDirectory), encryptedDirectory);
  const store = await PrivateHubStore.open(encryptedDirectory, password);
  const metrics = { count, expectedSaves };
  try {
    const catalogue = await readPrivateHubCatalogue(store);
    metrics.catalogueSha256 = normalizedFingerprint(catalogue, count, marker, expectedSaves);
    // This diagnostic reads the compiled TypeScript-private path method without
    // replacing it or exposing a key. Authentication still uses the real store.
    const primaryPath = store.recordPath('catalogue');
    metrics.primaryCiphertextSha256 = await ciphertextFingerprint(primaryPath, encryptedDirectory);
    if (expectedSaves > 0) {
      const backup = await store.readBackupRecord('catalogue');
      try {
        metrics.backupCatalogueSha256 = normalizedFingerprint(parseVhaJson(backup), count, marker, expectedSaves - 1);
      } finally { backup.fill(0); }
      metrics.backupCiphertextSha256 = await ciphertextFingerprint(primaryPath + '.bak', encryptedDirectory);
      assert.deepEqual(metrics.backupCatalogueSha256, metrics.catalogueSha256);
    } else {
      assert.equal(fs.existsSync(primaryPath + '.bak'), false);
    }
  } finally { await store.lock(); }
  assert.equal(store.locked, true);
  // Prove the authenticated reader drained its IO and relinquished its OS lease.
  const lease = await PrivateHubLease.acquire(encryptedDirectory);
  await lease.release();
  metrics.checks = { primaryAuthenticated: true, backupAuthenticated: expectedSaves > 0,
    exactNotesRevision: true, noCatalogueWrites: true, storeLocked: true, leaseReacquiredAndReleased: true };
  configuration.password = ''; configuration.marker = '';
  await send({ type: 'complete', metrics });
  allowFinalQuit = true;
  app.quit();
}
void main().catch(fail);
