import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { extractFile } from '@electron/asar';

const root = path.resolve(import.meta.dirname, '..');

function packageTarget(args, platform = process.platform, arch = process.arch) {
  const mac = platform === 'darwin' && arch === 'arm64';
  const linux = platform === 'linux' && arch === 'x64';
  if (!mac && !linux) {
    throw new Error('Build on Apple Silicon macOS or AMD64 Linux.');
  }
  const host = mac ? 'mac' : 'linux';
  if (args.length !== 1 || !['release', `${host}-test`].includes(args[0])) {
    throw new Error(`Expected release or ${host}-test without additional arguments.`);
  }
  return host;
}

function readGit(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

export function testRevision(git = readGit, env = process.env) {
  if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== root) {
    throw new Error('Run test packaging from the project Git checkout.');
  }
  const commit = git('rev-parse', '--verify', 'HEAD');
  const dirty = git('status', '--porcelain=v1', '--untracked-files=all') !== '';
  if (!/^[0-9a-f]{40}$/.test(commit) ||
      (env.GITHUB_ACTIONS === 'true' && (env.GITHUB_SHA !== commit || dirty))) {
    throw new Error('Cannot identify the test build with the checked-out commit.');
  }
  return { commit, dirty };
}

export function testBuildId({ commit, dirty }) {
  return `test-${commit}-${dirty ? 'dirty' : 'clean'}`;
}

function writeRecord(output, record) {
  const target = path.join(output, 'TEST-BUILD.json');
  fs.mkdirSync(output, { recursive: true });
  const temporary = `${target}.${randomUUID()}`;
  fs.writeFileSync(temporary, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  fs.renameSync(temporary, target);
}

function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: 'inherit' });
}

export function packageApp(args, {
  platform = process.platform, arch = process.arch, execute = run,
  revision = testRevision, output = path.join(root, 'release-test'),
} = {}) {
  const host = packageTarget(args, platform, arch);
  const npm = (script) => execute('npm', ['run', script]);
  if (args[0] === 'release') {
    npm(`electron:${host}:release`);
    return;
  }

  const mac = host === 'mac';
  const initial = revision();
  npm('media:prepare');
  npm('build:prod');
  const source = revision();
  if (testBuildId(initial) !== testBuildId(source)) {
    throw new Error('The checkout changed during compilation.');
  }
  const id = testBuildId(source);
  // A failed rerun must never leave an earlier successful label on new output.
  writeRecord(output, { status: 'incomplete' });
  execute('electron-builder', [
    'build', ...(mac ? ['--mac', 'dir', '--arm64'] : ['--linux', 'deb', '--x64']),
    '--publish', 'never', '--config.directories.output=release-test',
    `--config.extraMetadata.theatrumBuild=${id}`,
  ]);
  npm(mac ? 'media:source:test' : 'media:source:linux:test');
  npm(`verify:${host}:test`);
  const resources = mac ? 'mac-arm64/Theatrum Ex Machina.app/Contents/Resources' : 'linux-unpacked/resources';
  const archive = path.join(output, resources, 'app.asar');
  const packaged = JSON.parse(extractFile(archive, 'package.json').toString('utf8'));
  if (packaged.theatrumBuild !== id || testBuildId(revision()) !== id) {
    throw new Error('The packaged test build does not match the checkout.');
  }
  writeRecord(output, { status: 'verified', version: packaged.version, target: mac ? 'mac-arm64' : 'linux-amd64', ...source });
  console.log(`Verified ${id} (release-test/TEST-BUILD.json)`);
}

if (process.argv[1] === import.meta.filename) {
  packageApp(process.argv.slice(2));
}
