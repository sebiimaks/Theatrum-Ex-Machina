import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';

const projectDirectory = path.resolve(__dirname, '..');
const packageVersion = JSON.parse(
  fs.readFileSync(path.join(projectDirectory, 'package.json'), 'utf8'),
).version;
const temporaryDirectories: string[] = [];

function createFixture(): {
  legalDirectory: string;
  releaseDirectory: string;
  sourceDirectory: string;
} {
  const fixtureDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'theatrum-media-source-package-'),
  );
  temporaryDirectories.push(fixtureDirectory);
  const sourceDirectory = path.join(fixtureDirectory, 'sources');
  const legalDirectory = path.join(fixtureDirectory, 'legal');
  const releaseDirectory = path.join(fixtureDirectory, 'release');
  fs.mkdirSync(sourceDirectory, { recursive: true });
  fs.mkdirSync(legalDirectory, { recursive: true });

  for (const fileName of [
    'ffmpeg-8.1.4.tar.xz',
    'x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz',
    'BUILD-MANIFEST.txt',
  ]) {
    fs.writeFileSync(path.join(sourceDirectory, fileName), `${fileName}\n`);
  }
  for (const fileName of [
    'GPL-2.0-or-later.txt',
    'FFMPEG-LICENSE.md',
    'X264-LICENSE.txt',
  ]) {
    fs.writeFileSync(path.join(legalDirectory, fileName), `${fileName}\n`);
  }

  return { legalDirectory, releaseDirectory, sourceDirectory };
}

function packageSource(
  fixture: ReturnType<typeof createFixture>,
  platformSuffix?: string,
) {
  const arguments_ = [
    path.join(projectDirectory, 'bin', 'package-media-source.sh'),
    fixture.releaseDirectory,
  ];
  if (platformSuffix !== undefined) {
    arguments_.push(platformSuffix);
  }
  return spawnSync('sh', arguments_, {
    encoding: 'utf8',
    env: {
      ...process.env,
      MEDIA_LEGAL_OUTPUT_DIR: fixture.legalDirectory,
      MEDIA_SOURCE_OUTPUT_DIR: fixture.sourceDirectory,
    },
  });
}

afterEach(() => {
  temporaryDirectories.splice(0).forEach((directory) => {
    fs.rmSync(directory, { force: true, recursive: true });
  });
});

test('media-source packaging preserves the existing unsuffixed archive name', () => {
  const fixture = createFixture();
  const result = packageSource(fixture);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(
    fixture.releaseDirectory,
    `theatrum-ex-machina-media-source-v${packageVersion}.tar.xz`,
  )));
});

test('media-source packaging safely appends a platform suffix', () => {
  const fixture = createFixture();
  const result = packageSource(fixture, 'linux-amd64');
  assert.equal(result.status, 0, result.stderr);

  const archivePath = path.join(
    fixture.releaseDirectory,
    `theatrum-ex-machina-media-source-v${packageVersion}-linux-amd64.tar.xz`,
  );
  assert.ok(fs.existsSync(archivePath));
  const listing = spawnSync('tar', ['-tJf', archivePath], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const archiveRoot = `theatrum-ex-machina-media-source-v${packageVersion}-linux-amd64`;
  assert.ok(listing.stdout.split(/\r?\n/).includes(`${archiveRoot}/sources/ffmpeg-8.1.4.tar.xz`));
});

test('the longest allowed suffix preserves all archive members', () => {
  const fixture = createFixture();
  const result = packageSource(fixture, 'a'.repeat(64));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const archive = path.join(fixture.releaseDirectory, fs.readdirSync(fixture.releaseDirectory)[0]);
  const listing = spawnSync('tar', ['-tf', archive], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  assert.equal(listing.stdout.trim().split(/\r?\n/).length, 7);
});

test('archive verification accepts only the expected files and anonymous ownership', () => {
  const fixture = createFixture();
  const extraName = '._BUILD-MANIFEST.txt';
  fs.writeFileSync(path.join(fixture.sourceDirectory, extraName), 'metadata');
  const first = packageSource(fixture);
  assert.equal(first.status, 0, first.stderr);
  const archiveName = fs.readdirSync(fixture.releaseDirectory)[0];
  const archivePath = path.join(fixture.releaseDirectory, archiveName);
  const original = fs.readFileSync(archivePath);

  // Vary the input timestamp and permissions without changing the file contents.
  const manifest = path.join(fixture.sourceDirectory, 'BUILD-MANIFEST.txt');
  fs.chmodSync(manifest, 0o600);
  fs.utimesSync(manifest, 1, 1);
  const second = packageSource(fixture);
  assert.equal(second.status, 0, second.stderr);
  assert.ok(original.equals(fs.readFileSync(archivePath)));

  const verifier = path.join(projectDirectory, 'bin', 'verify-media-source.mjs');
  const verify = () => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { pathToFileURL } from 'node:url';
    const { verifyMediaSourceArchive } = await import(pathToFileURL(process.argv[1]));
    verifyMediaSourceArchive(process.argv[2], process.argv[3]);
  `, verifier, archivePath, archiveName.slice(0, -'.tar.xz'.length)], { encoding: 'utf8' });
  const result = verify();
  assert.equal(result.status, 0, result.stderr);

  const unpacked = path.join(fixture.releaseDirectory, 'unpacked');
  fs.mkdirSync(unpacked);
  const extracted = spawnSync('tar', ['-xf', archivePath, '-C', unpacked]);
  assert.equal(extracted.status, 0);
  const root = fs.readdirSync(unpacked)[0];
  fs.writeFileSync(path.join(unpacked, root, extraName), 'metadata');
  const listing = spawnSync('tar', ['-tf', archivePath], { encoding: 'utf8' });
  assert.equal(listing.status, 0);
  const members = listing.stdout.trim().split(/\r?\n/);
  const extra = `${root}/${extraName}`;
  fs.chmodSync(path.join(unpacked, extra), 0o644);
  fs.utimesSync(path.join(unpacked, extra), 946684800, 946684800);
  const version = spawnSync('tar', ['--version'], { encoding: 'utf8' });
  const bsd = version.stdout.startsWith('bsdtar');
  const ids = bsd ? ['--uid', '0', '--gid', '0'] : ['--owner=0', '--group=0'];
  const repack = (owner: string[], entries: string[]) => {
    const result = spawnSync('tar', [
      '-cJf', archivePath, '--format=ustar', ...owner, '-C', unpacked, ...entries,
    ], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
    assert.equal(result.status, 0);
  };

  // Each negative case changes just one aspect of a known-good listing.
  repack([...ids, '--numeric-owner'], members);
  assert.equal(verify().status, 0);
  const executable = path.join(unpacked, root, 'BUILD-MANIFEST.txt');
  fs.chmodSync(executable, 0o755);
  repack([...ids, '--numeric-owner'], members);
  assert.match(verify().stderr, /Unexpected corresponding-source member or nonstandard metadata/);
  fs.chmodSync(executable, 0o644);
  repack([...ids, '--numeric-owner'], [extra, ...members]);
  assert.match(verify().stderr, /Unexpected corresponding-source member or nonstandard metadata/);
  repack(bsd ? [...ids, '--uname', 'fixture'] : ['--owner=fixture:0', '--group=0'], members);
  assert.match(verify().stderr, /Unexpected corresponding-source member or nonstandard metadata/);
});

test('media-source packaging rejects linked inputs without creating an archive', () => {
  const fixture = createFixture();
  const input = path.join(fixture.sourceDirectory, 'BUILD-MANIFEST.txt');
  fs.renameSync(input, input + '.original');
  fs.symlinkSync(input + '.original', input);
  const result = packageSource(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing or linked corresponding-source input/);
  assert.deepEqual(fs.readdirSync(fixture.releaseDirectory), []);
});

test('media-source packaging rejects unsafe platform suffixes', () => {
  const fixture = createFixture();
  for (const invalidSuffix of ['../linux-amd64', 'Linux AMD64', '-linux', 'linux-']) {
    const result = packageSource(fixture, invalidSuffix);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid media-source platform suffix/);
  }
  assert.equal(fs.existsSync(fixture.releaseDirectory), false);
});
