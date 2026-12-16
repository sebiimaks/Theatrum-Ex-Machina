// Synthetic packaged full-host memory measurement. Never shipped or used for signing acceptance.
import assert from 'node:assert/strict';
import fixturePaths from './native-fixture-paths.cjs';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repository = await fs.realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
fixturePaths.requireRepository(repository);
assert.equal(process.platform, 'darwin');
const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
const args = process.argv.slice(2);
assert.ok(args.length >= 3 && args.length <= 5, 'Provide workspace test app, catalogue size, cycle count and optional full/full-save/cancel/capsule/availability/sessions control and process-group count.');
const exercise = args[3] ?? 'full';
assert.ok(['full', 'full-save', 'cancel', 'capsule', 'availability', 'sessions'].includes(exercise));
const sourceApp = path.resolve(repository, args[0]);
assert.ok(sourceApp.startsWith(repository + path.sep) && sourceApp.endsWith('.app'));
assert.equal(await fs.realpath(sourceApp), sourceApp);
const count = Number(args[1]);
const cycles = Number(args[2]);
assert.ok([1000, 100000].includes(count));
assert.ok(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 10);
const processGroups = Number(args[4] ?? 1);
assert.ok([1, 2, 5].includes(processGroups) && cycles * processGroups <= 10);
assert.ok(processGroups === 1 || ['capsule', 'full-save'].includes(exercise), 'Grouped lifetimes require protected prompts or the save/lock workflow.');
const inside = (root, file) => file.startsWith(root + path.sep);
async function safeTree(root, directory = root) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) { assert.ok(inside(root, await fs.realpath(file)), 'Bundle links must remain in their own bundle.'); }
    else if (entry.isDirectory()) { await safeTree(root, file); }
    else { assert.ok(entry.isFile(), 'Unexpected bundle file type.'); }
  }
}
await safeTree(sourceApp);
const wire = await getCurrentFuseWire(sourceApp);
assert.equal(wire.version, '1');
// Never flip a fuse or invalidate a verified ASAR identity to run a fixture.
assert.equal(wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], 48,
  'The fixture launcher cannot run with embedded ASAR integrity enabled; no fuse will be changed.');
const relativeMaterials = ['Contents/Resources/app.asar', 'Contents/MacOS/Theatrum Ex Machina',
  'Contents/Info.plist', 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
  'Contents/Resources/privacy-tools/private-hub-lock', 'Contents/Resources/privacy-tools/private-touch-id.node'];
const unpackedPrefix = 'Contents/Resources/app.asar.unpacked/';
async function unpackedMaterials(appRoot) {
  const root = path.join(appRoot, 'Contents', 'Resources', 'app.asar.unpacked');
  let stat;
  try { stat = await fs.lstat(root); }
  catch (error) { if (error.code === 'ENOENT') { return []; } throw error; }
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'Unpacked package content must have a physical directory.');
  const files = [];
  async function visit(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      assert.ok(!entry.isSymbolicLink(), 'Unpacked package content must not follow links.');
      if (entry.isDirectory()) { await visit(file); }
      else {
        assert.ok(entry.isFile(), 'Unpacked package content must contain regular files.');
        files.push(path.relative(appRoot, file));
      }
    }
  }
  await visit(root);
  return files.sort();
}
const unpackedFiles = await unpackedMaterials(sourceApp);
relativeMaterials.push(...unpackedFiles);
async function digest(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) { hash.update(bytes); }
  return hash.digest('hex');
}
const original = new Map(await Promise.all(relativeMaterials.map(async file => [file, await digest(path.join(sourceApp, file))])));
const main = asar.extractFile(path.join(sourceApp, relativeMaterials[0]), 'main.js').toString('utf8');
assert.match(main, /const PRIVATE_HUB_UI_READY = process\.platform === 'darwin';/);
assert.match(main, /createPrivateHubMenu/);
const entries = asar.listPackage(path.join(sourceApp, relativeMaterials[0]));
assert.ok(!entries.some(entry => /private-(?:package-memory|performance-probe|paging-probe)/.test(entry)));
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim();
assert.equal(git('remote', 'get-url', 'origin'), 'https://github.com/sebiimaks/Theatrum-Ex-Machina.git');
assert.equal(git('branch', '--show-current'), 'private-hubs');
const sourceFiles = ['bin/native-fixture-paths.cjs',
  'node/private-package-memory-native.cjs', 'node/private-package-memory-capsule-native.cjs', 'node/private-package-memory-seed.cjs',
  'node/private-performance-probe.cjs', 'node/private-paging-probe.cjs', 'node/private-package-memory-verify.cjs', 'bin/benchmark-private-package-memory.mjs'];
const driverHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async file => [file, await digest(path.join(repository, file))])));
const fixture = await fs.mkdtemp(path.join(fixturePaths.requireTemporaryDirectory(), 'private-package-memory-'));
const fixtureApp = path.join(fixture, 'Private package fixture.app');
const resources = path.join(fixtureApp, 'Contents', 'Resources');
const password = 'Synthetic packaged password ' + randomBytes(24).toString('hex');
const marker = 'PACKAGED_MEMORY_' + randomBytes(24).toString('hex');
const forbidden = [password, marker].flatMap(value => [Buffer.from(value), Buffer.from(value, 'utf16le')]);
const metadata = { repository, branch: git('branch', '--show-current'), head: git('rev-parse', 'HEAD'),
  dirty: Boolean(git('status', '--porcelain')), sourceApp, count, cycles, exercise, processGroups, totalCycles: cycles * processGroups, idleSeconds: 30,
  archiveSha256: original.get(relativeMaterials[0]), materialHashes: Object.fromEntries(original), driverHashes,
  method: (exercise === 'sessions' ? 'Fresh protected session infrastructure with permanent denial handlers, packaged revocable unlock protocol, real availability queries and all six cleanup operations, without windows or an ordinary renderer. This is a diagnostic analogue, not exact production callback ownership. ' : exercise === 'availability' ? 'Real hub-header and native availability queries with lease cleanup, no private windows, sessions or ordinary renderer. ' : exercise === 'capsule' ? 'Standalone real protected password prompts, default lifecycle and completed real availability queries before cancellation, without main.js, normal renderer or application/open coordinator. ' : 'Full ordinary host and real private coordinator. ') + 'Copied unsigned test bundle uses untouched payload.asar modules and packaged UI assets. Only synthetic OS dialogs, singleton and recent-document adapters are replaced. Separate seeding process. No forced GC, heap dump, cache eviction or privacy-policy overrides. Files are warm after seed/integrity verification; this is not a cold-cache experiment. Aggregate working sets count shared pages. The full-save control edits only one synthetic note per cycle and authenticates the primary and previous backup in separate verification processes outside measurement. Group restarts reuse the same encrypted fixture and profile without deletion or cache clearing; all recorded process exits are confirmed before restart. Source package remains untouched; not signing acceptance.' };
await fs.writeFile(path.join(fixture, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
process.stdout.write(JSON.stringify({ fixture, count, cycles, exercise, processGroups }) + '\n');

async function verifySourceUnchanged() {
  assert.deepEqual(await unpackedMaterials(sourceApp), unpackedFiles);
  for (const [relative, hash] of original) { assert.equal(await digest(path.join(sourceApp, relative)), hash); }
  for (const [relative, hash] of Object.entries(driverHashes)) { assert.equal(await digest(path.join(repository, relative)), hash); }
}
async function verifyPayloadUnchanged() {
  assert.deepEqual(await unpackedMaterials(fixtureApp), unpackedFiles);
  const expectedUnpacked = unpackedFiles.map(relative => [relative.slice(unpackedPrefix.length), original.get(relative)])
    .sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(await inventory(path.join(resources, 'payload.asar.unpacked')), expectedUnpacked);
  for (const [relative, hash] of original) {
    const target = relative === relativeMaterials[0] ? path.join(resources, 'payload.asar') : path.join(fixtureApp, relative);
    assert.equal(await digest(target), hash);
  }
  for (const relative of unpackedFiles) {
    assert.equal(await digest(path.join(resources, 'payload.asar.unpacked', relative.slice(unpackedPrefix.length))), original.get(relative));
  }
}
async function prepare() {
  await fs.cp(sourceApp, fixtureApp, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  await safeTree(fixtureApp);
  assert.deepEqual(await unpackedMaterials(fixtureApp), unpackedFiles);
  for (const [relative, hash] of original) { assert.equal(await digest(path.join(fixtureApp, relative)), hash); }
  await fs.rename(path.join(resources, 'app.asar'), path.join(resources, 'payload.asar'));
  await fs.cp(path.join(resources, 'app.asar.unpacked'), path.join(resources, 'payload.asar.unpacked'),
    { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false });
  await verifyPayloadUnchanged();
}
const preparedLaunchers = new Set();
async function launcher(mode) {
  const directory = path.join(fixture, mode + '-launcher');
  if (!preparedLaunchers.has(mode)) {
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'private-package-memory-fixture', version: '0.0.0', main: 'main.cjs' }));
  const driver = mode === 'seed' ? 'private-package-memory-seed.cjs' : mode === 'verify' ? 'private-package-memory-verify.cjs'
    : ['capsule', 'availability', 'sessions'].includes(exercise) ? 'private-package-memory-capsule-native.cjs' : 'private-package-memory-native.cjs';
  await fs.writeFile(path.join(directory, 'main.cjs'), "'use strict';\nrequire(" + JSON.stringify(path.join(repository, 'node', driver)) + ');\n');
  preparedLaunchers.add(mode);
  }
  // The previous launcher contains only fixture code, never production payload.
  asar.uncache(path.join(resources, 'app.asar'));
  await asar.createPackage(directory, path.join(resources, 'app.asar'));
}
function validate(value, depth = 0) {
  assert.ok(depth < 20);
  if (Array.isArray(value)) { assert.ok(value.length <= 100); for (const item of value) { validate(item, depth + 1); } }
  else if (value && typeof value === 'object') {
    assert.ok(Object.keys(value).length <= 100);
    for (const [key, item] of Object.entries(value)) { assert.match(key, /^[a-zA-Z][a-zA-Z0-9]{0,60}$/); validate(item, depth + 1); }
  } else { assert.ok(typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER)); }
}
async function waitForRecordedExit(records) {
  const started = performance.now();
  let passes = 0;
  while (performance.now() - started < 15_000) {
    passes++;
    let alive = 0;
    for (const { pid } of records) {
      try { process.kill(pid, 0); alive++; }
      catch (error) { if (error.code !== 'ESRCH') { throw new Error('Recorded process exit could not be confirmed.'); } }
    }
    if (alive === 0) { return { knownProcessCount: records.length, disappearancePasses: passes,
      allRecordedProcessesGone: true, disappearanceMs: performance.now() - started }; }
    // A reused PID causes a conservative failure. Never signal/kill these PIDs.
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Recorded process remained present after fixture closure; no next group will start.');
}
async function run(mode, group = 0) {
  assert.ok(mode === 'seed' ? group === 0 : mode === 'verify' ? group >= 0 && group <= processGroups : group >= 0 && group < processGroups);
  await launcher(mode);
  const label = mode === 'verify' ? 'verify-group-' + group : mode === 'measure' && processGroups > 1 ? 'measure-group-' + (group + 1) : mode;
  const partialName = label === 'measure' ? 'partial-results.json' : label + '-partial-results.json';
  const profile = path.join(fixture, mode === 'seed' ? 'seed-profile' : mode === 'verify' ? 'verify-profile' : 'profile');
  await fs.mkdir(path.join(profile, 'temporary'), { recursive: true });
  const environment = { ...process.env, TMPDIR: path.join(profile, 'temporary'),
    TMP: path.join(profile, 'temporary'), TEMP: path.join(profile, 'temporary'), PORTABLE_EXECUTABLE_DIR: path.join(profile, 'settings') };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'CHROME_LOG_FILE',
    'FFREPORT', 'THEATRUM_PACKAGED_SMOKE_TEST', 'VIDEO_HUB_APP_SIN_MEDIA_TOOLS']) { delete environment[key]; }
  const child = spawn(path.join(fixtureApp, 'Contents', 'MacOS', 'Theatrum Ex Machina'),
    ['--private-package-fixture=' + fixture, '--user-data-dir=' + path.join(profile, 'user-data'),
      '--disk-cache-dir=' + path.join(profile, 'disk-cache'), '--crash-dumps-dir=' + path.join(profile, 'crash-dumps')],
    { cwd: repository, env: environment, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout.on('data', () => undefined); child.stderr.on('data', () => undefined);
  let stage = 'startup'; let completed; let failure; let chain = Promise.resolve();
  let reportedProcesses; let closeTimer;
  const launchedAt = performance.now();
  const partial = [];
  const timer = setTimeout(() => { failure ??= new Error('Packaged memory fixture timed out at ' + stage); child.kill('SIGKILL'); }, 600_000);
  child.on('message', message => {
    chain = chain.then(async () => {
      if (failure) { return; }
      if (message?.type === 'stage') {
        assert.match(message.stage, /^[a-z-]{1,50}$/); stage = message.stage;
        process.stdout.write(JSON.stringify({ mode, group, stage }) + '\n');
      } else if (message?.type === 'cycle') {
        assert.equal(mode, 'measure'); assert.equal(message.index, partial.length); validate(message.metrics);
        partial.push(message.metrics);
        await fs.writeFile(path.join(fixture, partialName), JSON.stringify(partial, null, 2) + '\n');
      } else if (message?.type === 'complete') {
        assert.equal(completed, undefined); validate(message.metrics); completed = message.metrics;
        closeTimer = setTimeout(() => {
          failure ??= new Error('Completed fixture did not close; no next group will start.'); child.kill('SIGKILL');
        }, 15_000);
      } else if (message?.type === 'owned-processes') {
        assert.equal(reportedProcesses, undefined);
        assert.ok(Array.isArray(message.processes) && message.processes.length > 0 && message.processes.length <= 100);
        validate(message.processes);
        reportedProcesses = message.processes.map(item => {
          assert.deepEqual(Object.keys(item).sort(), ['creationTime', 'pid']);
          assert.ok(Number.isSafeInteger(item.pid) && item.pid > 1 && item.pid < 2 ** 31 && item.pid !== process.pid);
          return { pid: item.pid, creationTime: item.creationTime };
        });
        assert.equal(new Set(reportedProcesses.map(item => item.pid)).size, reportedProcesses.length);
        assert.ok(reportedProcesses.some(item => item.pid === child.pid));
      } else if (message?.type === 'failure') {
        const line = Number.isSafeInteger(message.line) ? message.line : 0;
        const diagnostic = message.diagnostic;
        if (diagnostic) { validate(diagnostic); }
        await fs.writeFile(path.join(fixture, label + '-failure.json'), JSON.stringify({ stage, line, ...(diagnostic ? { diagnostic } : {}) }, null, 2) + '\n');
        throw new Error('Packaged memory fixture failed at ' + stage + ' (fixture line ' + line + ')');
      } else { throw new Error('Unexpected fixture message'); }
    }).catch(error => { failure ??= error; child.kill('SIGKILL'); });
  });
  const ended = new Promise((resolve, reject) => {
    child.once('error', () => reject(new Error('Packaged fixture could not start')));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  child.send({ type: 'configuration', count, cycles, cycleOffset: group * cycles, expectedSaves: group * cycles, exercise, idleSeconds: 30, password, marker }, error => {
    if (error) { failure ??= new Error('Fixture configuration failed'); child.kill('SIGKILL'); }
  });
  try {
    const exit = await ended; await chain;
    if (failure) { throw failure; }
    assert.equal(exit.code, 0, 'Unexpected fixture exit at ' + stage); assert.equal(exit.signal, null); assert.ok(completed);
    if (mode === 'measure') { assert.equal(partial.length, cycles); }
    clearTimeout(closeTimer);
    if (mode === 'measure' && ['capsule', 'full-save'].includes(exercise)) { assert.ok(reportedProcesses); }
    // Other historical controls still get direct-child closure confirmation.
    const records = reportedProcesses ?? [{ pid: child.pid, creationTime: 0 }];
    const termination = { mainClosed: true, mainExitCode: exit.code, noExitSignal: true,
      elapsedUntilCloseMs: performance.now() - launchedAt, ...await waitForRecordedExit(records) };
    await fs.writeFile(path.join(fixture, label + '-process-exit.json'), JSON.stringify({ processes: records, termination }, null, 2) + '\n');
    await fs.writeFile(path.join(fixture, label + '-results.json'), JSON.stringify(completed, null, 2) + '\n');
    process.stdout.write(JSON.stringify({ mode, group, closed: true, knownProcessCount: records.length }) + '\n');
    return { metrics: completed, termination };
  } finally { clearTimeout(timer); clearTimeout(closeTimer); }
}
async function scan(root) {
  assert.equal(await fs.realpath(root), root);
  let files = 0;
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    assert.ok(!entry.isSymbolicLink());
    assert.ok(![password, marker].some(value => entry.name.includes(value)));
    const file = path.join(root, entry.name);
    if (entry.isDirectory()) { files += await scan(file); }
    else {
      assert.ok(entry.isFile()); const bytes = await fs.readFile(file);
      try { assert.ok(!forbidden.some(value => bytes.includes(value)), 'Private plaintext found in persistent fixture storage'); }
      finally { bytes.fill(0); }
      files++;
    }
  }
  return files;
}
async function inventory(root) {
  const entries = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    assert.ok(!entry.isSymbolicLink()); const file = path.join(root, entry.name);
    if (entry.isDirectory()) { for (const [name, hash] of await inventory(file)) { entries.push([entry.name + '/' + name, hash]); } }
    else { assert.ok(entry.isFile()); entries.push([entry.name, await digest(file)]); }
  }
  return entries.sort(([a], [b]) => a.localeCompare(b));
}
try {
  await prepare();
  const seeded = await run('seed');
  const seed = seeded.metrics;
  const before = await inventory(path.join(fixture, 'encrypted-hub'));
  const scans = { seed: await scan(path.join(fixture, 'seed-profile')),
    encryptedBefore: await scan(path.join(fixture, 'encrypted-hub')) };
  // Seeding, hashing and scanning finish before launching the measured process.
  const measurements = []; const processExits = [seeded.termination];
  const authenticatedChecks = [];
  let catalogueFile;
  const ordinaryBefore = await inventory(path.join(fixture, 'ordinary-hub'));
  const ordinaryCatalogue = JSON.parse(await fs.readFile(path.join(fixture, 'ordinary-hub', 'Synthetic.scaena'), 'utf8'));
  if (exercise === 'full-save') {
    const verified = await run('verify');
    authenticatedChecks.push(verified.metrics); processExits.push(verified.termination);
    const digest = Buffer.from(verified.metrics.primaryCiphertextSha256).toString('hex');
    const matches = before.filter(([name, hash]) => name.endsWith('.sealed') && hash === digest);
    assert.equal(matches.length, 1); catalogueFile = matches[0][0];
    assert.ok(!before.some(([name]) => name === catalogueFile + '.bak'));
    assert.deepEqual(await inventory(path.join(fixture, 'encrypted-hub')), before);
  }
  scans.profile = 0; scans.encryptedAfter = 0; scans.ordinary = 0; scans.verifier = 0;
  for (let group = 0; group < processGroups; group++) {
    const measured = await run('measure', group);
    measurements.push(measured.metrics); processExits.push(measured.termination);
    const after = await inventory(path.join(fixture, 'encrypted-hub'));
    if (exercise === 'full-save') {
      const verified = await run('verify', group + 1);
      authenticatedChecks.push(verified.metrics); processExits.push(verified.termination);
      const baselineFingerprint = authenticatedChecks[0].catalogueSha256;
      assert.deepEqual(verified.metrics.catalogueSha256, baselineFingerprint);
      assert.deepEqual(verified.metrics.backupCatalogueSha256, baselineFingerprint);
      const allowed = name => name === catalogueFile || name === catalogueFile + '.bak';
      assert.deepEqual(after.filter(([name]) => !allowed(name)), before.filter(([name]) => !allowed(name)),
        'Only the authenticated catalogue and its backup may change.');
      assert.equal(after.length, before.length + 1);
      assert.equal(new Map(after).get(catalogueFile), Buffer.from(verified.metrics.primaryCiphertextSha256).toString('hex'));
      assert.equal(new Map(after).get(catalogueFile + '.bak'), Buffer.from(verified.metrics.backupCiphertextSha256).toString('hex'));
      assert.deepEqual(await inventory(path.join(fixture, 'encrypted-hub')), after, 'Verification must not mutate the hub.');
      const ordinaryAfter = await inventory(path.join(fixture, 'ordinary-hub'));
      const ordinaryMetadata = name => ['Synthetic.scaena', 'Synthetic.scaena.bak'].includes(name);
      assert.equal(ordinaryAfter.length, ordinaryBefore.length + 1);
      assert.deepEqual(ordinaryAfter.filter(([name]) => !ordinaryMetadata(name)), ordinaryBefore.filter(([name]) => !ordinaryMetadata(name)));
      // The real host rotates a catalogue backup before pausing; both copies
      // must retain exactly the seeded durable catalogue, allowing key ordering.
      for (const name of ['Synthetic.scaena', 'Synthetic.scaena.bak']) {
        assert.deepEqual(JSON.parse(await fs.readFile(path.join(fixture, 'ordinary-hub', name), 'utf8')), ordinaryCatalogue);
      }
      scans.verifier += await scan(path.join(fixture, 'verify-profile'));
    } else { assert.deepEqual(after, before, 'Read-only memory exercise changed encrypted data'); }
    scans.profile += await scan(path.join(fixture, 'profile'));
    scans.encryptedAfter += await scan(path.join(fixture, 'encrypted-hub'));
    scans.ordinary += await scan(path.join(fixture, 'ordinary-hub'));
    await verifyPayloadUnchanged(); await verifySourceUnchanged();
    await fs.writeFile(path.join(fixture, 'groups-results.json'), JSON.stringify({ measurements, processExits, scans, authenticatedChecks }, null, 2) + '\n');
  }
  await fs.writeFile(path.join(fixture, 'results.json'), JSON.stringify({ metadata, seed,
    ...(processGroups === 1 ? { measured: measurements[0] } : {}), measurements, processExits,
    scans, authenticatedChecks, encryptedUnchanged: exercise !== 'full-save',
    savedCatalogueOnly: exercise === 'full-save', payloadUnchanged: true }, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ passed: true, fixture, scans }) + '\n');
} finally {
  for (const bytes of forbidden) { bytes.fill(0); }
  await verifySourceUnchanged();
  // Preserve all test evidence and synthetic encrypted fixtures for review.
}
