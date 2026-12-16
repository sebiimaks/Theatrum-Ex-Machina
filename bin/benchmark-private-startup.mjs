import assert from 'node:assert/strict';
import fixturePaths from './native-fixture-paths.cjs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareCompiledStartup, verifyCompiledStartup } from './private-startup-compiled.mjs';

// Explicit native benchmark: synthetic data only; no production performance hooks.
const repository = await fs.realpath(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
fixturePaths.requireRepository(repository);
const require = createRequire(import.meta.url);
const electronPackage = path.dirname(require.resolve('electron/package.json'));
const relative = (await fs.readFile(path.join(electronPackage, 'path.txt'), 'utf8')).trim();
assert.ok(relative && !path.isAbsolute(relative) && !relative.split(/[\\/]/).includes('..'));
const executable = await fs.realpath(path.join(electronPackage, 'dist', relative));
fixturePaths.requireElectron(executable, electronPackage);
const sizes = (process.env.THEATRUM_STARTUP_SIZES ?? '1000,10000,100000').split(',').map(Number);
const repetitions = Number(process.env.THEATRUM_STARTUP_REPETITIONS ?? 2);
const profileGallery = process.env.THEATRUM_STARTUP_PROFILE_GALLERY === '1';
const measureDetails = process.env.THEATRUM_STARTUP_DETAILS === '1';
const measureStages = process.env.THEATRUM_STARTUP_STAGES === '1';
const measureMemory = process.env.THEATRUM_STARTUP_MEMORY === '1';
const measurePaging = process.env.THEATRUM_STARTUP_PAGING === '1';
const keepVisible = process.env.THEATRUM_STARTUP_KEEP_VISIBLE === '1';
const visibilityDiagnostic = process.env.THEATRUM_STARTUP_VISIBILITY_DIAGNOSTIC === '1';
assert.ok(!visibilityDiagnostic || measurePaging);
const imageDiagnostic = process.env.THEATRUM_STARTUP_IMAGE_DIAGNOSTIC === '1';
assert.ok(!imageDiagnostic || measurePaging);
const admissionDiagnostic = process.env.THEATRUM_STARTUP_ADMISSION_DIAGNOSTIC === '1';
assert.ok(!admissionDiagnostic || (imageDiagnostic && keepVisible && !visibilityDiagnostic));
const retryInterruption = process.env.THEATRUM_STARTUP_RETRY_INTERRUPTION === '1';
assert.ok(!retryInterruption || (imageDiagnostic && keepVisible && !visibilityDiagnostic && !admissionDiagnostic));
const finalIdleSeconds = Number(process.env.THEATRUM_STARTUP_FINAL_IDLE_SECONDS ?? 0);
assert.ok(Number.isInteger(finalIdleSeconds) && finalIdleSeconds >= 0 && finalIdleSeconds <= 30 && finalIdleSeconds % 5 === 0);
assert.ok(!finalIdleSeconds || measureMemory);
const previewCount = measurePaging ? 960 : 96;
const codeMode = process.env.THEATRUM_STARTUP_CODE ?? 'source';
assert.ok(['source', 'compiled', 'paired'].includes(codeMode));
const pagingSort = process.env.THEATRUM_STARTUP_PAGING_SORT ?? 'catalogue';
const reopenCount = Number(process.env.THEATRUM_STARTUP_REOPENS ?? 1);
assert.ok(Number.isInteger(reopenCount) && reopenCount >= 1 && reopenCount <= 24);
assert.ok(reopenCount <= 4 || (codeMode === 'compiled' && measureMemory && measurePaging));
assert.ok(['catalogue', 'name'].includes(pagingSort));
assert.ok(pagingSort === 'catalogue' || measurePaging);
const cacheMode = process.env.THEATRUM_STARTUP_CACHE ?? 'uncontrolled';
assert.ok(['uncontrolled', 'paired'].includes(cacheMode));
assert.ok(!(measurePaging || measureMemory) || (cacheMode === 'uncontrolled' && !profileGallery && !measureStages && !measureDetails),
  'Measure paging/memory separately from cold-cache and attribution experiments.');
const cacheHelper = cacheMode === 'paired' ? path.join(repository, 'tmp/private-cold-cache-stage/private-startup-cache') : undefined;
if (cacheHelper) {
  assert.equal(process.platform, 'darwin');
  assert.equal(await fs.realpath(cacheHelper), cacheHelper);
  const helperStat = await fs.lstat(cacheHelper);
  assert.ok(helperStat.isFile() && !helperStat.isSymbolicLink() && helperStat.nlink === 1);
  await fs.access(cacheHelper, fs.constants.X_OK);
}
assert.ok(sizes.length > 0 && sizes.length <= 3 && sizes.every(size => [1000, 10000, 100000].includes(size)));
assert.ok(Number.isInteger(repetitions) && repetitions >= 1 && repetitions <= 5);
if (retryInterruption) {
  // Scope the observer to the only gallery timers that can use 300/600 ms.
  // Parse in the launcher, never add the compiler to measured Electron code.
  const ts = require('typescript');
  const source = await fs.readFile(path.join(repository, 'private-gallery/gallery.js'), 'utf8');
  const tree = ts.createSourceFile('gallery.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const timers = [];
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'setTimeout') {
      timers.push(node.arguments[1]?.getText(tree));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.deepEqual(timers.sort(), ['500', '500', 'job.attempts * 300', '(attempt + 1) * 350', '(attempt + 1) * 350', '220'].sort());
  assert.match(source, /const IMAGE_ATTEMPTS = 3;/);
}
const fixture = await fs.mkdtemp(path.join(fixturePaths.requireTemporaryDirectory(), 'private-startup-native-'));
const compiled = codeMode !== 'source' ? await prepareCompiledStartup(repository, fixture) : undefined;
if (compiled) { await verifyCompiledStartup(repository, fixture, compiled); }
const sourceFiles = ['bin/native-fixture-paths.cjs',
  'node/private-hub-session.ts', 'node/private-catalogue-recovery.ts', 'node/private-hub-store.ts',
  'node/private-hub-catalogue.ts', 'node/vha-file-persistence.ts',
  'node/private-gallery-request.ts', 'node/private-hub-browser.ts', 'private-gallery/gallery.js',
  'bin/benchmark-private-startup.mjs', 'node/private-startup-native.cjs', 'bin/private-startup-cache.c',
  ...(compiled ? ['bin/private-startup-compiled.mjs'] : []),
  ...(measureMemory ? ['node/private-performance-probe.cjs'] : []),
  ...(measurePaging ? ['node/private-paging-probe.cjs'] : []),
  ...(imageDiagnostic ? ['node/private-image-diagnostic.cjs'] : []),
  ...(visibilityDiagnostic ? ['node/private-visibility-probe.cjs'] : []),
  ...(admissionDiagnostic ? ['node/private-admission-probe.cjs'] : []),
  ...(retryInterruption ? ['node/private-retry-interruption-probe.cjs', 'node/private-retry-timer-probe.cjs'] : [])];
const sourceHashes = Object.fromEntries(await Promise.all(sourceFiles.map(async name =>
  [name, createHash('sha256').update(await fs.readFile(path.join(repository, name))).digest('hex')])));
const metadata = { nodeVersion: process.versions.node, electronVersion: require('electron/package.json').version,
  platform: process.platform, architecture: process.arch, cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length,
  memoryBytes: os.totalmem(), sourceHashes, repetitions, profileGallery, measureDetails, measureStages, measureMemory, measurePaging, imageDiagnostic, keepVisible, visibilityDiagnostic, admissionDiagnostic, retryInterruption, finalIdleSeconds, pagingSort, reopenCount, cacheMode,
  ...(cacheHelper ? { cacheHelperSha256: createHash('sha256').update(await fs.readFile(cacheHelper)).digest('hex') } : {}),
  codeMode, ...(compiled ? { compiled: compiled.metadata } : {}),
  syntheticPreviewCount: previewCount, previewWidth: 256, previewHeight: 144,
  note: (cacheHelper ? 'Alternating cold/warm fresh-process pairs; only marked synthetic hub file-data pages are evicted or warmed, with residency verified. Reopening observes natural cache warmth without eviction. OS binaries, filesystem metadata and device/controller caches are uncontrolled. '
    : 'Fresh Electron processes and fresh private renderer sessions; fixture fingerprints read and warm encrypted file data before trials. OS caches are not purged. ')
    + (measureMemory ? 'Memory measurements include the native benchmark; source-mode processes additionally load TypeScript, compiled-mode processes do not. Compiler preparation stays in the parent launcher outside Electron measurements. This is not a packaged full-app measurement. Aggregate process working sets double-count shared memory; sampled maxima can miss brief synchronous peaks. No heap dumps or forced garbage collection. ' : '')
    + 'Unlock and gallery timings exclude cache checkpoints, Electron bootstrap and password-entry UI. Two animation frames indicate a paint opportunity, not measured GPU presentation. Request durations may overlap. Resource timings can be unavailable for the custom protocol.' };
await fs.writeFile(path.join(fixture, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
const marker = 'STARTUP_PRIVATE_CANARY_' + randomBytes(24).toString('hex');
const password = 'Synthetic startup password ' + randomBytes(24).toString('hex');
const forbidden = [marker, password].flatMap(value => [Buffer.from(value), Buffer.from(value, 'utf16le')]);
let scannedFiles = 0;

async function scan(directory) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), 'Synthetic benchmark must not follow links.');
    if (entry.isDirectory()) { await scan(file); continue; }
    if (!entry.isFile()) { continue; }
    const bytes = await fs.readFile(file);
    assert.ok(!forbidden.some(pattern => bytes.includes(pattern)), 'Synthetic private content reached persistent storage.');
    scannedFiles++;
  }
}

function validate(value) {
  if (Array.isArray(value)) { assert.ok(value.length <= 100); value.forEach(validate); return; }
  if (value && typeof value === 'object') {
    assert.ok(Object.keys(value).length <= 40);
    for (const [key, child] of Object.entries(value)) {
      assert.match(key, /^[a-zA-Z][a-zA-Z0-9]{0,50}$/); validate(child);
    }
    return;
  }
  assert.ok(typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value) && value >= 0), 'Numeric benchmark results only.');
}

async function run(size, repetition, seed, cacheCondition, thumbnailBytes, runtimeMode = 'source') {
  const profile = path.join(fixture, `profile-${size}-${seed ? 'seed' : repetition}${cacheCondition ? '-' + cacheCondition : ''}-${runtimeMode}`);
  const temporary = path.join(profile, 'temporary');
  await fs.mkdir(temporary, { recursive: true });
  const env = { ...process.env, TMPDIR: temporary, TMP: temporary, TEMP: temporary,
    VIDEO_HUB_APP_SIN_MEDIA_TOOLS: path.join(repository, 'build', 'media-tools') };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'CHROME_LOG_FILE', 'FFREPORT']) { delete env[key]; }
  const start = performance.now();
  const child = spawn(executable, [path.join(repository, 'node', 'private-startup-native.cjs'),
    '--private-startup-fixture=' + fixture, '--private-startup-profile=' + profile,
    '--private-startup-code=' + runtimeMode,
    ...(runtimeMode === 'compiled' ? ['--private-startup-module-root=' + compiled.moduleRoot] : []),
    '--user-data-dir=' + path.join(profile, 'user-data'), '--disk-cache-dir=' + path.join(profile, 'disk-cache'),
    '--crash-dumps-dir=' + path.join(profile, 'crash-dumps')], { cwd: repository, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout.on('data', () => undefined); child.stderr.on('data', () => undefined);
  let result;
  let failure;
  let stage = 'starting';
  const completedCycles = [];
  const timeout = setTimeout(() => { failure = new Error('Benchmark timed out at ' + stage + ' after ' + completedCycles.length + ' completed cycles'); child.kill('SIGKILL'); }, Math.max(180_000, (reopenCount + 1) * 20000 + finalIdleSeconds * 1000 + 60000));
  child.on('message', message => {
    try {
      if (message?.type === 'progress' && /^[a-z-]+$/.test(message.stage)) { stage = message.stage; }
      else if (message?.type === 'cycle') {
        validate(message.result); assert.equal(message.index, completedCycles.length);
        completedCycles.push(message.result);
        writeFileSync(path.join(profile, 'cycle-results.json'), JSON.stringify(completedCycles, null, 2) + '\n');
      }
      else if (message?.type === 'result') { validate(message.result); result = message.result; }
      else if (message?.type === 'failed') {
        failure = new Error('Benchmark failed at ' + stage + ' after ' + completedCycles.length + ' completed cycles; fixture line ' + (Number.isSafeInteger(message.line) ? message.line : 0));
        if (message.diagnostic) { validate(message.diagnostic); failure.diagnostic = message.diagnostic; }
      }
    } catch (error) { failure = error; child.kill('SIGKILL'); }
  });
  child.send({ type: 'configuration', size, seed, marker, password, profileGallery, measureDetails, measureStages, measureMemory, measurePaging, imageDiagnostic, keepVisible, visibilityDiagnostic, admissionDiagnostic, retryInterruption, finalIdleSeconds, previewCount, pagingSort, reopenCount,
    cacheCondition, cacheHelper, thumbnailBytes, retryStartWith600: retryInterruption && repetition % 2 === 1 });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); }).finally(() => clearTimeout(timeout));
  if (failure) {
    if (failure.diagnostic) { process.stderr.write(JSON.stringify({ diagnostic: failure.diagnostic }) + '\n'); }
    throw failure;
  }
  assert.equal(code, 0); assert.ok(result);
  const processWallMs = performance.now() - start;
  await scan(profile);
  return { ...result, processWallMs };
}

async function hubIdentity(size) {
  const directory = path.join(fixture, 'hub-' + size);
  const entries = (await fs.readdir(directory)).sort();
  const digest = createHash('sha256');
  let count = 0;
  for (const name of entries) {
    const file = path.join(directory, name);
    const stat = await fs.lstat(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1);
    if (name === '.private-hub.lock') { assert.equal(stat.size, 0); continue; }
    assert.ok(name === 'private-hub.json' || name === '.private-startup-synthetic' || /^[a-f0-9]{64}\.sealed$/.test(name));
    digest.update(name + '\0').update(await fs.readFile(file)); count++;
  }
  return { count, sha256: digest.digest('hex') };
}
const results = [];
const fixtureIdentities = [];
for (const size of sizes) {
  const seeded = await run(size, 0, true, undefined, undefined, compiled ? 'compiled' : 'source');
  if (cacheHelper) {
    await fs.writeFile(path.join(fixture, 'hub-' + size, '.private-startup-synthetic'),
      'theatrum-private-startup-synthetic-v1\n', { flag: 'wx', mode: 0o600 });
  }
  const identity = await hubIdentity(size);
  fixtureIdentities.push({ size, ...identity });
  for (let repetition = 0; repetition < repetitions; repetition++) {
    const conditions = cacheHelper ? (repetition % 2 ? ['warm', 'cold'] : ['cold', 'warm']) : [undefined];
    const runtimeModes = codeMode === 'paired' ? (repetition % 2 ? ['compiled', 'source'] : ['source', 'compiled']) : [codeMode];
    for (const cacheCondition of conditions) {
      for (const runtimeMode of runtimeModes) {
        results.push({ size, repetition, runtimeMode, ...(cacheCondition ? { cacheCondition } : {}),
          catalogueBytes: seeded.catalogueBytes, thumbnailBytes: seeded.thumbnailBytes,
          ...(await run(size, repetition, false, cacheCondition, seeded.thumbnailBytes, runtimeMode)) });
        assert.deepEqual(await hubIdentity(size), identity, 'Synthetic encrypted fixture changed during measurement.');
        await fs.writeFile(path.join(fixture, 'partial-results.json'), JSON.stringify({ metadata, results }, null, 2) + '\n');
      }
    }
  }
  await scan(path.join(fixture, 'hub-' + size));
}
const identityVerification = compiled ? await verifyCompiledStartup(repository, fixture, compiled) : undefined;
for (const [name, hash] of Object.entries(sourceHashes)) {
  assert.equal(createHash('sha256').update(await fs.readFile(path.join(repository, name))).digest('hex'), hash);
}
const report = { metadata, results, scannedFiles, fixtureIdentities, ...(identityVerification ? { identityVerification } : {}), passed: true };
await fs.writeFile(path.join(fixture, 'results.json'), JSON.stringify(report, null, 2) + '\n');
process.stdout.write(JSON.stringify({ fixture, ...report }, null, 2) + '\n');
