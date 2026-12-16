/* Synthetic, main-process startup measurements. No production instrumentation. */
'use strict';
const assert = require('node:assert/strict');
const fixturePaths = require('../bin/native-fixture-paths.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const os = require('node:os');

const project = path.resolve(__dirname, '..');
const stage = path.join(project, 'tmp/private-startup-stage');
const password = 'Synthetic startup benchmark password';
const [, , operation = '--run', ...args] = process.argv;

function registerSources() {
  require('ts-node').register({ project: path.join(project, 'tsconfig.persistence-tests.json'),
    transpileOnly: true, preferTsExts: true });
}

async function child(arguments_) {
  return new Promise((resolve, reject) => {
    const process_ = spawn(process.execPath, [__filename, ...arguments_], {
      cwd: project, env: { ...process.env, TMPDIR: path.join(stage, 'temp') }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = ''; let errors = '';
    process_.stdout.on('data', chunk => { output += chunk; });
    process_.stderr.on('data', chunk => { errors += chunk; });
    process_.once('error', reject);
    process_.once('close', code => {
      if (code !== 0) { reject(new Error(`Benchmark worker failed (${code}): ${errors}`)); return; }
      try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
  });
}

async function createFixture(directory, count) {
  registerSources();
  const { PrivateHubStore } = require('./private-hub-store.ts');
  const { writePrivateHubCatalogue } = require('./private-hub-catalogue.ts');
  const { NewImageElement } = require('../interfaces/final-object.interface.ts');
  const catalogue = { hubName: 'Synthetic startup benchmark', version: 3, addTags: [], removeTags: [], numOfFolders: 100,
    images: Array.from({ length: count }, (_, index) => ({ ...NewImageElement(),
      hash: `synthetic_${index.toString().padStart(6, '0')}`, fileName: `Synthetic video ${index}.mp4`,
      cleanName: `Synthetic video ${index}`, inputSource: 0, partialPath: `/folder-${index % 100}`,
      locations: [{ inputSource: 0, partialPath: `/folder-${index % 100}`, fileName: `Synthetic video ${index}.mp4` }],
      notes: `Synthetic note ${index}. This is generated test content, not a personal catalogue.`,
      tags: [`Collection/${index % 50}`, `Subject/${index % 20}`],
      duration: 120 + index % 3600, fileSize: 10_000_000 + index, width: 1920, height: 1080,
      birthtime: 1_700_000_000_000, mtime: 1_700_000_000_000, index, uuid: `synthetic-${index}`,
    })),
    inputDirs: { 0: { path: path.join(directory, 'unused-source'), watch: false } },
    screenshotSettings: { clipHeight: 144, clipSnippetLength: 1, clipSnippets: 0, fixed: true, height: 144, n: 3 } };
  const bytes = Buffer.byteLength(JSON.stringify(catalogue));
  const store = await PrivateHubStore.create(directory, password);
  try {
    await writePrivateHubCatalogue(store, catalogue);
    const activation = Buffer.from(JSON.stringify({ format: 'theatrum-private-hub-activation', version: 1, hubId: store.hubId }));
    try { await store.writeNewRecord('session:activation', activation); } finally { activation.fill(0); }
  } finally { await store.lock(); }
  return { count, bytes, directory };
}

async function measure(directory, count, recovery, repeats) {
  registerSources();
  // Patch exports before loading the session; all original operations still run.
  const crypto = require('./private-hub-crypto.ts');
  const lease = require('./private-hub-lock.ts');
  const storeModule = require('./private-hub-store.ts');
  const persistence = require('./vha-file-persistence.ts');
  const catalogue = require('./private-hub-catalogue.ts');
  const recoveryModule = require('./private-catalogue-recovery.ts');
  let sample; let phase = 'session'; let insideCatalogueParse = false;
  const add = (name, ms, bytes = 0) => {
    if (!sample) { return; }
    const metric = sample.metrics[name] ??= { count: 0, ms: 0, bytes: 0 };
    metric.count++; metric.ms += ms; metric.bytes += bytes;
  };
  function syncWrap(target, key, name, byteIndex) {
    const original = target[key];
    target[key] = function (...values) {
      const start = performance.now();
      try { return original.apply(this, values); }
      finally { add(`${phase}.${name}`, performance.now() - start, byteIndex === undefined ? 0 : values[byteIndex]?.length ?? 0); }
    };
  }
  function asyncWrap(target, key, name, newPhase, countFileBytes = false) {
    const original = target[key];
    target[key] = async function (...values) {
      const previous = phase; const active = newPhase ?? phase; phase = active;
      const start = performance.now();
      let result;
      try { result = await original.apply(this, values); return result; }
      finally {
        add(`${active}.${name}`, performance.now() - start, countFileBytes ? result?.bytes?.length ?? 0 : 0);
        phase = previous;
      }
    };
  }
  asyncWrap(crypto, 'unlockPrivateHub', 'kdf');
  asyncWrap(lease.PrivateHubLease, 'acquire', 'lease');
  asyncWrap(storeModule.PrivateHubStore, 'open', 'total', 'storeOpen');
  asyncWrap(storeModule.PrivateHubStore.prototype, 'readFile', 'fileRead', undefined, true);
  syncWrap(crypto, 'decryptPrivateHubRecord', 'decrypt', 3);
  const originalParse = persistence.parseVhaJson;
  persistence.parseVhaJson = function (...values) {
    const start = performance.now(); insideCatalogueParse = true;
    try { return originalParse.apply(this, values); }
    finally {
      insideCatalogueParse = false;
      add(`${phase}.parseAndValidate`, performance.now() - start, values[0]?.length ?? 0);
    }
  };
  const jsonParse = JSON.parse;
  JSON.parse = function (...values) {
    if (!insideCatalogueParse) { return jsonParse.apply(this, values); }
    const start = performance.now();
    try { return jsonParse.apply(this, values); }
    finally { add(`${phase}.jsonParse`, performance.now() - start); }
  };
  for (const name of ['recoverPrivateHubCatalogue', 'recoverPrivateHubCatalogueForOpening']) {
    if (typeof recoveryModule[name] === 'function') {
      asyncWrap(recoveryModule, name, 'total', 'recoveryPreflight');
    }
  }
  asyncWrap(catalogue, 'readPrivateHubCatalogue', 'total', 'catalogueRead');
  const { PrivateHubSession } = require('./private-hub-session.ts');
  asyncWrap(PrivateHubSession.prototype, 'ensureActivated', 'total', 'activation');
  const session = new PrivateHubSession(recovery ? { confirmCatalogueRecovery: async () => {
    throw new Error('Healthy fixture unexpectedly requested recovery');
  } } : {});
  const samples = [];
  try {
    for (let index = 0; index <= repeats; index++) {
      sample = { iteration: index, cache: index === 0 ? 'fresh-process-first-open-os-cache-uncontrolled' : 'same-process-repeat', metrics: {} };
      const before = process.cpuUsage();
      const start = performance.now();
      const opened = await session.unlock(directory, password);
      sample.unlockMs = performance.now() - start;
      sample.cpu = process.cpuUsage(before);
      assert.equal(opened.catalogue.images.length, count);
      assert.equal(session.status.state, 'unlocked');
      const finished = sample; sample = undefined;
      const lockStart = performance.now();
      await session.lock();
      finished.lockMs = performance.now() - lockStart;
      finished.memory = process.memoryUsage();
      samples.push(finished);
    }
  } finally { sample = undefined; await session.close(); }
  return { count, recoveryEnabled: recovery, samples, resourceUsage: process.resourceUsage() };
}

function median(values) {
  values = values.slice().sort((left, right) => left - right);
  const middle = Math.floor(values.length / 2);
  return values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
}

async function run() {
  assert.equal(await fs.realpath(project), project, 'Use the canonical workspace worktree');
  assert.equal(process.cwd(), project, 'Use an explicit project working directory');
  fixturePaths.requireRepository(project);
  if (operation === '--fixture' || operation === '--measure') {
    const [directory, rawCount, mode, rawRepeats] = args;
    assert.ok(path.resolve(directory).startsWith(stage + path.sep));
    const count = Number(rawCount); assert.ok([1000, 10000, 100000].includes(count));
    if (operation === '--measure') {
      assert.equal(await fs.realpath(directory), directory);
      assert.ok(mode === 'baseline' || mode === 'recovery');
      assert.ok(Number.isSafeInteger(Number(rawRepeats)) && Number(rawRepeats) >= 1 && Number(rawRepeats) <= 10);
    } else { assert.equal(await fs.realpath(path.dirname(directory)), path.dirname(directory)); }
    const result = operation === '--fixture' ? await createFixture(directory, count)
      : await measure(directory, count, mode === 'recovery', Number(rawRepeats));
    process.stdout.write(JSON.stringify(result)); return;
  }
  assert.equal(operation, '--run');
  const [label = 'baseline', existingFixtures] = args;
  assert.match(label, /^[a-z0-9-]{1,64}$/);
  fixturePaths.requireTemporaryDirectory();
  await fs.mkdir(stage, { recursive: true });
  assert.equal(await fs.realpath(stage), stage);
  const temporary = path.join(stage, 'temp');
  await fs.mkdir(temporary, { recursive: true });
  assert.equal(await fs.realpath(temporary), temporary);
  const runDirectory = await fs.mkdtemp(path.join(stage, `${label}-`));
  let fixtures;
  if (existingFixtures) {
    const input = path.resolve(existingFixtures);
    assert.ok(input.startsWith(stage + path.sep));
    assert.equal(await fs.realpath(input), input);
    fixtures = JSON.parse(await fs.readFile(input, 'utf8'));
    assert.equal(fixtures.format, 'theatrum-synthetic-startup-fixtures-v1');
  } else {
    fixtures = { format: 'theatrum-synthetic-startup-fixtures-v1', catalogues: [] };
    for (const count of [1000, 10000, 100000]) {
      fixtures.catalogues.push(await child(['--fixture', path.join(runDirectory, `hub-${count}`), String(count)]));
    }
  }
  const fixturePath = path.join(runDirectory, 'fixtures.json');
  await fs.writeFile(fixturePath, JSON.stringify(fixtures, null, 2));
  const results = { format: 'theatrum-private-startup-benchmark-v1', label, fixturePath,
    runtime: { node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model },
    notes: ['Synthetic activated hubs only; no previews, source access, IPC or rendering measured.',
      'Fresh worker does not imply cold filesystem cache; no cache eviction was attempted.',
      'Baseline without recovery callback is diagnostic only; never a production workaround.',
      'Nested instrumented intervals overlap and must not be added together.',
      'Source transpilation and module loading finish before session unlock timing.',
      'All real password derivation, lease, authentication, access and cleanup protections run.'],
    sourceSha256: Object.fromEntries(await Promise.all(['node/private-startup-benchmark.cjs', 'node/private-hub-session.ts',
      'node/private-hub-store.ts', 'node/private-catalogue-recovery.ts', 'node/private-hub-catalogue.ts',
      'node/vha-file-persistence.ts'].map(async file => [file,
      createHash('sha256').update(await fs.readFile(path.join(project, file))).digest('hex')]))), cases: [] };
  for (let index = 0; index < fixtures.catalogues.length; index++) {
    const fixture = fixtures.catalogues[index];
    const modes = index % 2 ? ['baseline', 'recovery'] : ['recovery', 'baseline'];
    for (const mode of modes) {
      const result = await child(['--measure', fixture.directory, String(fixture.count), mode, '5']);
      result.catalogueBytes = fixture.bytes;
      results.cases.push(result);
      process.stdout.write(`${fixture.count} ${mode}: first ${result.samples[0].unlockMs.toFixed(1)} ms; repeat median ${median(result.samples.slice(1).map(value => value.unlockMs)).toFixed(1)} ms\n`);
    }
  }
  const output = path.join(runDirectory, 'results.json');
  await fs.writeFile(output, JSON.stringify(results, null, 2));
  process.stdout.write(`Results: ${output}\nFixtures: ${fixturePath}\n`);
}

run().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
