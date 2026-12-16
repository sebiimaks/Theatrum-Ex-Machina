import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createPackage } from '@electron/asar';
import { load } from 'js-yaml';
import ts from 'typescript';

import { packageApp, testBuildId, testRevision } from '../bin/package-app.mjs';
import { checkReleaseWorktree } from '../bin/release-worktree.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { scripts, version } = JSON.parse(read('package.json'));
const commit = 'ba'.repeat(20);
const fork = 'https://github.com/sebiimaks/Theatrum-Ex-Machina.git';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'build-check-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function containsHomePath(text, testFile = false) {
  const normalized = text.replace(/%2[fF]|%5[cC]|\\/g, '/').replace(/\/+/g, '/');
  for (const match of normalized.matchAll(/(?:^|[^\w.-])(?:[a-z]:)?\/(?:users|home)\/([^\s/"'<>:]+)/giu)) {
    if (!testFile || match[1] !== 'test') return true;
  }
  return false;
}

test('home-path detection covers native and escaped separators without exposing matched text', () => {
  for (const prefix of ['Users', 'home', 'C:\\Users']) {
    const sample = '/' + prefix + '/sample-account/project';
    assert.ok(containsHomePath(sample, true));
    assert.ok(containsHomePath(sample.replaceAll('/', '\\\\')));
    assert.ok(containsHomePath(sample.replaceAll('/', '%2F')));
  }
  assert.equal(containsHomePath('src/app/components/home/view.ts'), false);
});

test('tracked text files omit developer home paths', { skip: !fs.existsSync(path.join(root, '.git')) }, () => {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const flagged = files.filter(file => {
    const fullPath = path.join(root, file);
    if (!fs.lstatSync(fullPath, { throwIfNoEntry: false })?.isFile()) return false;
    const bytes = fs.readFileSync(fullPath);
    return !bytes.includes(0) && containsHomePath(bytes.toString('utf8'), /\.test\.(ts|mjs)$/.test(file));
  });
  assert.equal(flagged.length, 0, 'Use project-relative paths or synthetic test fixtures instead of home paths.');
});

test('automatic validation checks main and pull requests without publishing or sharing credentials', () => {
  const source = read('.github/workflows/validation.yml');
  const workflow = load(source);
  const main = { branches: ['main'] };
  assert.deepEqual(workflow.on, { push: main, pull_request: main });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(Object.keys(workflow.jobs), ['validate']);
  const { validate } = workflow.jobs;
  assert.equal(validate.if, "github.repository == 'sebiimaks/Theatrum-Ex-Machina'");
  assert.equal(validate.permissions, undefined);
  const actions = validate.steps.filter(step => step.uses);
  assert.equal(actions.length, 2);
  assert.match(actions[0].uses, /^actions\/checkout@[a-f0-9]{40}$/);
  assert.equal(actions[0].with['persist-credentials'], false);
  assert.match(actions[1].uses, /^actions\/setup-node@[a-f0-9]{40}$/);
  assert.equal(actions[1].with['node-version-file'], '.nvmrc');
  assert.equal(actions[1].with['package-manager-cache'], false);
  const [prerequisites, ...commands] = validate.steps.filter(step => step.run).map(step => step.run);
  assert.match(prerequisites, /xvfb/);
  assert.deepEqual(commands, [
    'npm ci', 'npm run check', './node_modules/.bin/install-electron',
    'npm run media:ensure', 'xvfb-run --auto-servernum npm test', 'npm run build:prod',
  ]);
  assert.doesNotMatch(source, /secrets\.|--publish|electron-builder|gh release/i);
  const debian = load(read('.github/workflows/linux-deb.yml'));
  assert.deepEqual(debian.on, { workflow_dispatch: null });
  assert.deepEqual(debian.permissions, { contents: 'read' });
  const debJob = debian.jobs['build-linux-deb'];
  const upload = debJob.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.deepEqual(upload.with.path.trim().split('\n'), [
    '${{ steps.artifacts.outputs.deb-path }}', '${{ steps.artifacts.outputs.source-path }}',
    '${{ steps.artifacts.outputs.checksum-path }}', 'release-test/TEST-BUILD.json',
  ]);
  for (const job of [validate, debJob]) {
    for (const { run } of job.steps) {
      if (run) execFileSync('bash', ['-n'], { input: run });
    }
  }
});

test('every Node test runs exactly once and TypeScript tests prefer source over stale builds', () => {
  const suites = fs.readdirSync(path.join(root, 'node'), { recursive: true })
    .filter(name => /\.test\.(?:ts|mjs)$/.test(name)).map(name => `node/${name}`);
  const commands = Object.entries(scripts).filter(([name]) => name.startsWith('test:'))
    .flatMap(([, command]) => command.split(' && '));
  assert.equal(scripts.test, 'npm-run-all -s "test:**"');
  const registered = commands.map(command => {
    const filename = command.split(' ').at(-1).replace(/^\.\//, '');
    if (filename.endsWith('.ts')) {
      assert.match(command, /^ts-node --preferTsExts --project tsconfig\.persistence-tests\.json /);
    }
    return filename;
  });
  assert.deepEqual(registered.sort(), suites.sort());
  assert.ok(JSON.parse(read('tsconfig.persistence-tests.json')).include.includes('node/**/*.test.ts'));
  for (const task of ['tsc', 'templates', 'tests', 'lint']) {
    assert.ok(scripts.check.split(' && ').includes(`npm run check:${task}`));
  }
});

test('validation reports lint warnings and rejects unused declarations across project sources', () => {
  assert.match(scripts['check:tsc'], /--verbatimModuleSyntax\b/);
  assert.match(scripts['check:lint'], /--max-warnings=0\b/);
  assert.doesNotMatch(scripts['check:lint'], /--quiet\b/);
  const project = JSON.parse(read('angular.json')).projects['video-hub-app'];
  const patterns = project.architect.lint.options.lintFilePatterns;
  for (const file of ['main.ts', 'preload.ts', 'interfaces/electron-bridge.ts', 'node/main-ipc-close.test.ts',
    'src/app/components/home.component.ts', 'src/polyfills.ts']) {
    assert.ok(patterns.some(pattern => path.matchesGlob(file, pattern)), file);
  }
  assert.ok(!patterns.some(pattern => path.matchesGlob('tmp/checkout/main.ts', pattern)));
  for (const config of ['tsconfig.json', 'tsconfig-serve.json', 'tsconfig.worker.json']) {
    assert.equal(ts.parseConfigFileTextToJson(config, read(config)).config.compilerOptions.noUnusedLocals, true, config);
  }
  assert.equal(JSON.parse(read('tsconfig.json')).angularCompilerOptions.strictInjectionParameters, true);
});

test('production requires a clean, designated main worktree and exclusively the fork', t => {
  const directory = path.join(fixture(t), 'Theatrum-Ex-Machina');
  fs.mkdirSync(directory);
  const responses = {
    'rev-parse --show-toplevel': directory,
    'branch --show-current': 'main',
    'rev-parse HEAD': commit,
    'remote get-url --all origin': fork,
    'remote get-url --push --all origin': fork,
    'config --local --bool --get-all extensions.worktreeConfig': 'true',
    'config --worktree --get-all vha.releaseWorktree': 'true',
    'status --porcelain=v1 --untracked-files=all': '',
  };
  const failures = (overrides, cwd = directory, expectedHead) => checkReleaseWorktree({
    git: args => ({ ...responses, ...overrides })[args.join(' ')],
    directory: cwd,
    expectedHead,
  }).failures;
  assert.deepEqual(failures({}), []);
  assert.deepEqual(failures({}, directory, commit), []);
  const advanced = { 'rev-parse HEAD': 'cd'.repeat(20) };
  assert.deepEqual(failures(advanced), []);
  assert.match(failures(advanced, directory, commit)[0], /release commit changed/);
  assert.equal(failures({}, path.dirname(directory)).length, 1);
  for (const [key, value] of [
    ['branch --show-current', ''], ['branch --show-current', 'test'], ['rev-parse HEAD', ''],
    ['remote get-url --all origin', 'unrelated'],
    ['remote get-url --push --all origin', `${fork}\nunrelated`],
    ['config --local --bool --get-all extensions.worktreeConfig', ''],
    ['config --worktree --get-all vha.releaseWorktree', 'false'],
    ['status --porcelain=v1 --untracked-files=all', '?? file'],
  ]) {
    assert.equal(failures({ [key]: value }).length, 1, key);
  }
});

test('the generic command only delegates to native, verified release scripts', () => {
  assert.equal(scripts.electron, 'node ./bin/package-app.mjs release');
  const calls = [];
  const execute = (file, args) => calls.push([file, ...args]);
  const mac = { platform: 'darwin', arch: 'arm64', execute };
  const linux = { platform: 'linux', arch: 'x64', execute };
  packageApp(['release'], mac);
  packageApp(['release'], linux);
  assert.throws(() => packageApp(['release'], { ...linux, arch: 'arm64' }), /Build on/);
  assert.throws(() => packageApp(['mac-test'], linux), /Expected/);
  assert.throws(() => packageApp(['release', '--publish=always'], mac), /Expected/);
  assert.deepEqual(calls, [
    ['npm', 'run', 'electron:mac:release'], ['npm', 'run', 'electron:linux:release'],
  ]);
  const pinnedCheck = 'npm run release:preflight -- "$release_commit"';
  assert.deepEqual(scripts['release:prepare'].split(' && '), [
    'release_commit=$(git rev-parse --verify HEAD)', pinnedCheck,
    'npm run media:prepare', 'npm run build:prod', pinnedCheck,
  ]);
  for (const [target, flags, source, verify] of [
    ['mac:release', '--mac dmg --arm64', 'media:source', 'verify:mac:release'],
    ['mac:local', '--mac zip --arm64', 'media:source', 'verify:mac:release'],
    ['linux:release', '--linux deb --x64', 'media:source:linux', 'verify:linux:release'],
  ]) {
    assert.deepEqual(scripts[`electron:${target}`].split(' && '), [
      'npm run release:prepare', `electron-builder build ${flags} --publish never`,
      `npm run ${source}`, `npm run ${verify}`, 'npm run buildsize',
    ]);
  }
});

test('local test builds disclose edits and CI requires a clean matching commit', () => {
  const git = status => (...args) => args[0] === 'status' ? status : args[1] === '--show-toplevel' ? root : commit;
  const ci = { GITHUB_ACTIONS: 'true', GITHUB_SHA: commit };
  assert.deepEqual(testRevision(git('?? untracked'), {}), { commit, dirty: true });
  assert.deepEqual(testRevision(git(''), ci), { commit, dirty: false });
  assert.throws(() => testRevision(git(' M package.json'), ci), /Cannot identify/);
  assert.throws(() => testRevision(git(''), { ...ci, GITHUB_SHA: 'bad' }), /Cannot identify/);
});

test('a change in source state during compilation stops before packaging', () => {
  const calls = [];
  const revisions = [{ commit, dirty: true }, { commit, dirty: false }];
  assert.throws(() => packageApp(['mac-test'], {
    platform: 'darwin', arch: 'arm64', revision: () => revisions.shift(),
    execute: (file, args) => calls.push([file, ...args].join(' ')),
  }), /checkout changed/);
  assert.deepEqual(calls, ['npm run media:prepare', 'npm run build:prod']);
});

for (const mac of [true, false]) {
  const host = mac ? 'mac' : 'linux';
  test(`${host} test packages must contain the verified revision before receiving a build record`, async t => {
    const output = fixture(t);
    const source = path.join(output, 'input');
    const resources = path.join(output, mac ? 'mac-arm64/Theatrum Ex Machina.app/Contents/Resources' : 'linux-unpacked/resources');
    fs.mkdirSync(source);
    fs.mkdirSync(resources, { recursive: true });
    const revision = () => ({ commit, dirty: mac });
    const id = testBuildId(revision());
    assert.equal(id, `test-${commit}-${mac ? 'dirty' : 'clean'}`);
    fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version, theatrumBuild: id }));
    await createPackage(source, path.join(resources, 'app.asar'));
    const calls = [];
    const options = {
      platform: mac ? 'darwin' : 'linux', arch: mac ? 'arm64' : 'x64', revision, output,
      execute: (file, args) => calls.push([file, ...args].join(' ')),
    };
    const args = [`${host}-test`];
    assert.equal(scripts[`electron:${host}:test`], `node ./bin/package-app.mjs ${args[0]}`);
    packageApp(args, options);
    assert.deepEqual(calls, [
      'npm run media:prepare', 'npm run build:prod',
      `electron-builder build ${mac ? '--mac dir --arm64' : '--linux deb --x64'} --publish never ` +
        `--config.directories.output=release-test --config.extraMetadata.theatrumBuild=${id}`,
      mac ? 'npm run media:source:test' : 'npm run media:source:linux:test', `npm run verify:${host}:test`,
    ]);
    const record = () => JSON.parse(fs.readFileSync(path.join(output, 'TEST-BUILD.json'), 'utf8'));
    assert.deepEqual(record(), {
      status: 'verified', version, target: mac ? 'mac-arm64' : 'linux-amd64', ...revision(),
    });
    assert.throws(() => packageApp(args, {
      ...options, revision: () => ({ commit, dirty: !mac }),
    }), /does not match/);
    assert.deepEqual(record(), { status: 'incomplete' });
    assert.throws(() => packageApp(args, {
      ...options, execute: (_, argv) => {
        if (argv[1] === `verify:${host}:test`) throw new Error('verification failed');
      },
    }), /verification failed/);
    assert.deepEqual(record(), { status: 'incomplete' });
  });
}
