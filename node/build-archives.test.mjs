import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const tar = require('tar');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-archive-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the three build tools resolve the adapter with one patched, development-only tar', () => {
  const { packages } = require('../package-lock.json');
  const archives = Object.entries(packages).filter(([name, pkg]) =>
    !pkg.link && (/(^|\/)node_modules\/tar$/.test(name) || pkg.name === 'tar'));
  assert.equal(archives.length, 1);
  const [[, archive]] = archives;
  assert.equal(archive.dev, true);
  assert.equal(archive.version, '8.1.9');
  assert.equal(archive.version, require('../bin/tar-streams/package.json').dependencies.tar);
  const adapter = require.resolve('../bin/tar-streams');
  assert.equal(createRequire(adapter)('tar/package.json').version, archive.version);
  for (const parent of ['app-builder-lib', 'node-gyp', 'pacote']) {
    const fromParent = createRequire(require.resolve(parent + '/package.json'));
    assert.equal(fromParent.resolve('tar'), adapter, parent);
  }
});

test('pacote can pack a directory, read its manifest and finish extracting executable files', async t => {
  const root = fixture(t);
  const source = path.join(root, 'project');
  const archive = path.join(root, 'archive.tgz');
  const dest = path.join(root, 'unpacked');
  const pkg = { name: 'local-fixture', version: '1.0.0', bin: 'tool.cjs' };
  const options = { cache: path.join(root, 'cache'), offline: true, ignoreScripts: true };
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify(pkg));
  fs.writeFileSync(path.join(source, 'tool.cjs'), 'test', { mode: 0o644 });

  const pacote = require('pacote');
  await pacote.tarball.file(source, archive, {
    ...options, tree: { path: source, package: pkg, isProjectRoot: true },
  });
  assert.equal((await pacote.manifest(archive, options)).name, pkg.name);
  await pacote.extract(archive, dest, options);
  const tool = path.join(dest, 'tool.cjs');
  assert.equal(fs.readFileSync(tool, 'utf8'), 'test');
  if (process.platform !== 'win32') assert.ok(fs.statSync(tool).mode & 0o100);
});

test('missing inputs fail both file and streamed archive creation', async t => {
  const cwd = fixture(t);
  const file = path.join(cwd, 'output.tar');
  await assert.rejects(tar.create({ cwd, file }, ['missing']), { code: 'ENOENT' });
  await assert.rejects(buffer(tar.c({ cwd }, ['missing'])), { code: 'ENOENT' });
});

test('file extraction and streamed header filtering preserve strip and consume the full input', async t => {
  const root = fixture(t);
  const archive = path.join(root, 'headers.tgz');
  fs.writeFileSync(path.join(root, 'test.h'), 'header');
  fs.writeFileSync(path.join(root, 'extra.txt'), 'extra');
  await tar.create({ file: archive, cwd: root, prefix: 'source', gzip: true }, ['test.h', 'extra.txt']);
  const dest = path.join(root, 'builder');
  await require('app-builder-lib/out/util/electronGet').extractArchive(archive, dest);
  assert.equal(fs.readFileSync(path.join(dest, 'test.h'), 'utf8'), 'header');

  const headers = path.join(root, 'headers');
  fs.mkdirSync(headers);
  let drained = false;
  async function* download() {
    yield fs.readFileSync(archive);
    for (let i = 0; i < 64; i++) yield Buffer.alloc(512);
    drained = true;
  }
  await pipeline(Readable.from(download()), tar.extract({
    cwd: headers, strip: 1, filter: name => name.endsWith('.h'),
  }));
  assert.equal(drained, true);
  assert.deepEqual(fs.readdirSync(headers), ['test.h']);
  assert.equal(fs.readFileSync(path.join(headers, 'test.h'), 'utf8'), 'header');
});

test('a failed entry rejects the whole extraction even when another file succeeds', async t => {
  const root = fixture(t);
  const file = path.join(root, 'source.tgz');
  fs.mkdirSync(path.join(root, 'nested'));
  fs.writeFileSync(path.join(root, 'first'), 'ok');
  fs.writeFileSync(path.join(root, 'nested', 'second'), 'second');
  await tar.create({ file, cwd: root, gzip: true }, ['first', 'nested/second']);

  for (const mode of ['file', 'stream']) {
    const cwd = path.join(root, mode);
    fs.mkdirSync(cwd);
    // The second entry needs a directory where a regular file already exists.
    fs.writeFileSync(path.join(cwd, 'nested'), 'keep');
    let ended = false;
    const result = mode === 'file'
      ? tar.extract({ file, cwd })
      : pipeline(fs.createReadStream(file), tar.x({ cwd }).on('end', () => { ended = true; }));
    await assert.rejects(result, { tarCode: 'TAR_ENTRY_ERROR' });
    assert.equal(ended, false);
    assert.equal(fs.readFileSync(path.join(cwd, 'nested'), 'utf8'), 'keep');
  }
});

test('an extraction failure or interrupted input cannot signal successful completion', async t => {
  const cwd = fixture(t);
  async function* interrupted() {
    yield Buffer.alloc(100);
    throw new Error('interrupted');
  }
  const badArchive = path.join(cwd, 'bad.tgz');
  fs.writeFileSync(badArchive, 'invalid');
  await assert.rejects(require('pacote').manifest(badArchive, {
    cache: path.join(cwd, 'cache'), offline: true, ignoreScripts: true,
  }), { code: 'TAR_BAD_ARCHIVE' });
  for (const [input, error] of [
    [[Buffer.from('invalid')], { code: 'TAR_BAD_ARCHIVE' }],
    [interrupted(), /interrupted/],
  ]) {
    let ended = false;
    const sink = tar.x({ cwd }).on('end', () => { ended = true; });
    await assert.rejects(pipeline(Readable.from(input), sink), error);
    assert.equal(ended, false);
  }
});
