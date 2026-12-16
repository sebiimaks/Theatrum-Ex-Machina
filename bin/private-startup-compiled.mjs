import assert from 'node:assert/strict';
import fixturePaths from './native-fixture-paths.cjs';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const within = (root, target) => target === root || target.startsWith(root + path.sep);
const normalized = (root, target) => path.relative(root, target).split(path.sep).join('/');

// Do not inspect paths outside the checkout, or follow a link out of it.
// Missing compiler module-resolution candidates simply do not exist.
function readable(candidate) {
  const absolute = path.resolve(candidate);
  if (!within(checkout, absolute)) { return false; }
  let cursor = checkout;
  for (const segment of path.relative(checkout, absolute).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    let stat;
    try { stat = fs.lstatSync(cursor); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') { return false; } throw error; }
    if (stat.isSymbolicLink()) { return false; }
  }
  return true;
}
function readFile(filename) {
  assert.ok(readable(filename), 'Compiled benchmark input must remain inside the checkout without links.');
  assert.ok(fs.lstatSync(filename).isFile());
  return fs.readFileSync(filename);
}

// Compilation is a parent-only preparation step. Measured Electron processes
// load the emitted production modules without TypeScript or a transpilation hook.
export async function prepareCompiledStartup(repository, fixture) {
  fixturePaths.requireRepository(repository);
  assert.ok(readable(fixture) && fs.realpathSync(fixture) === fixture);
  assert.equal(path.dirname(fixture), path.join(repository, 'tmp'));
  assert.match(path.basename(fixture), /^private-startup-native-[A-Za-z0-9]+$/);
  const moduleRoot = path.join(fixture, 'compiled');
  fs.mkdirSync(moduleRoot, { mode: 0o700 }); // Existing output is never reused.

  const require = createRequire(path.join(repository, 'package.json'));
  const compilerPath = path.join(repository, 'node_modules/typescript/lib/typescript.js');
  const compilerBytes = readFile(compilerPath);
  const ts = require(compilerPath);
  const configPath = path.join(repository, 'tsconfig-serve.json');
  const configBytes = readFile(configPath);
  const directoryEntries = name => {
    const entries = { files: [], directories: [] };
    if (!readable(name) || !fs.lstatSync(name).isDirectory()) { return entries; }
    for (const child of fs.readdirSync(name)) {
      const stat = fs.lstatSync(path.join(name, child));
      if (stat.isFile()) { entries.files.push(child); }
      else if (stat.isDirectory()) { entries.directories.push(child); }
    }
    return entries;
  };
  const parseHost = {
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    fileExists: name => readable(name) && fs.lstatSync(name).isFile(),
    readFile: name => readable(name) ? fs.readFileSync(name, 'utf8') : undefined,
    readDirectory: (root, extensions, excludes, includes, depth) => readable(root)
      ? ts.matchFiles(root, extensions, excludes, includes, ts.sys.useCaseSensitiveFileNames, repository,
        depth, directoryEntries, name => { assert.ok(readable(name)); return fs.realpathSync(name); }) : [],
  };
  const parsedText = ts.parseConfigFileTextToJson(configPath, configBytes.toString('utf8'));
  assert.ok(!parsedText.error, 'Production TypeScript configuration could not be parsed.');
  const parsed = ts.parseJsonConfigFileContent(parsedText.config, parseHost, repository, {
    outDir: moduleRoot, rootDir: repository, noEmitOnError: true,
  }, configPath);
  assert.equal(parsed.errors.length, 0, 'Production TypeScript configuration is invalid.');
  assert.ok(parsed.fileNames.length > 0);
  const host = ts.createCompilerHost(parsed.options);
  host.fileExists = parseHost.fileExists;
  host.readFile = parseHost.readFile;
  host.readDirectory = parseHost.readDirectory;
  host.directoryExists = name => readable(name) && fs.lstatSync(name).isDirectory();
  host.getDirectories = name => directoryEntries(name).directories;
  host.realpath = name => { assert.ok(readable(name)); return fs.realpathSync(name); };
  host.getCurrentDirectory = () => repository;
  const outputs = [];
  host.writeFile = (name, contents, byteOrderMark, onError, sources) => {
    const filename = path.resolve(name);
    assert.ok(within(moduleRoot, filename) && filename !== moduleRoot, 'Compiler output escaped the fixture.');
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    assert.ok(readable(path.dirname(filename)));
    const bytes = Buffer.from((byteOrderMark ? '\uFEFF' : '') + contents);
    fs.writeFileSync(filename, bytes, { flag: 'wx', mode: 0o600 });
    outputs.push({ path: normalized(moduleRoot, filename), bytes: bytes.length, sha256: digest(bytes),
      sources: (sources ?? []).map(source => normalized(repository, source.fileName)).sort() });
  };
  const started = performance.now();
  const program = ts.createProgram(parsed.fileNames, parsed.options, host);
  const sources = program.getSourceFiles().map(source => {
    assert.ok(within(repository, path.resolve(source.fileName)));
    const bytes = readFile(source.fileName);
    return { path: normalized(repository, source.fileName), declaration: source.isDeclarationFile,
      bytes: bytes.length, sha256: digest(bytes) };
  }).sort((a, b) => a.path.localeCompare(b.path));
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) {
    const summary = diagnostics.slice(0, 20).map(diagnostic => {
      const location = diagnostic.file && within(repository, path.resolve(diagnostic.file.fileName))
        ? normalized(repository, diagnostic.file.fileName) : 'compiler';
      return `${location}: TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;
    }).join('\n');
    throw new Error('Compiled startup benchmark failed its production TypeScript check:\n' + summary);
  }
  const emission = program.emit();
  assert.ok(!emission.emitSkipped && emission.diagnostics.length === 0);
  const compileMs = performance.now() - started;
  assert.ok(outputs.length > 0);
  for (const source of sources) {
    assert.equal(digest(readFile(path.join(repository, source.path))), source.sha256,
      'Production source changed during compilation.');
  }
  assert.equal(digest(readFile(configPath)), digest(configBytes));
  outputs.sort((a, b) => a.path.localeCompare(b.path));

  // Keep production fixed-path resolution and strict no-link checks intact.
  // These are application assets and native helpers, never catalogue data.
  const assets = [];
  function copyAsset(relative) {
    const source = path.join(repository, relative);
    assert.ok(readable(source));
    const stat = fs.lstatSync(source);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(source).sort()) { copyAsset(path.join(relative, name)); }
      return;
    }
    assert.ok(stat.isFile() && stat.nlink === 1);
    const bytes = readFile(source);
    const destination = path.join(moduleRoot, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    assert.ok(readable(path.dirname(destination)));
    fs.writeFileSync(destination, bytes, { flag: 'wx', mode: stat.mode & 0o777 });
    assert.equal(digest(readFile(destination)), digest(bytes));
    assets.push({ path: relative.split(path.sep).join('/'), bytes: bytes.length, sha256: digest(bytes) });
  }
  for (const name of ['private-unlock', 'private-conversion', 'private-gallery', 'private-recovery',
    'private-password-preload.cjs', 'private-conversion-preload.cjs', 'private-gallery-preload.cjs',
    'build/privacy-tools/private-hub-lock', 'build/privacy-tools/private-touch-id.node']) { copyAsset(name); }
  assets.sort((a, b) => a.path.localeCompare(b.path));
  const manifest = {
    compilerVersion: ts.version, compilerSha256: digest(compilerBytes), configSha256: digest(configBytes),
    optionOverrides: { outDir: '<fixture>/compiled', rootDir: '<repository>', noEmitOnError: true },
    sources, outputs, assets,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  fs.writeFileSync(path.join(fixture, 'compiled-manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
  return { moduleRoot, metadata: {
    compilerSha256: manifest.compilerSha256, configSha256: manifest.configSha256,
    manifestSha256: digest(manifestBytes), sourceManifestSha256: digest(JSON.stringify(sources)),
    outputManifestSha256: digest(JSON.stringify(outputs)), assetManifestSha256: digest(JSON.stringify(assets)),
    sourceCount: sources.length, outputCount: outputs.length, assetCount: assets.length,
    outputBytes: outputs.reduce((sum, output) => sum + output.bytes, 0), compileMs,
  } };
}

/** Verify the exact compiler inputs and emitted payload after measurement. */
export async function verifyCompiledStartup(repository, fixture, prepared) {
  fixturePaths.requireRepository(repository);
  assert.ok(readable(fixture) && fs.realpathSync(fixture) === fixture);
  assert.equal(path.dirname(fixture), path.join(repository, 'tmp'));
  assert.match(path.basename(fixture), /^private-startup-native-[A-Za-z0-9]+$/);
  const moduleRoot = path.join(fixture, 'compiled');
  assert.equal(prepared.moduleRoot, moduleRoot);
  const manifestBytes = readFile(path.join(fixture, 'compiled-manifest.json'));
  assert.equal(digest(manifestBytes), prepared.metadata.manifestSha256);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  assert.equal(digest(readFile(path.join(repository, 'node_modules/typescript/lib/typescript.js'))), manifest.compilerSha256);
  assert.equal(digest(readFile(path.join(repository, 'tsconfig-serve.json'))), manifest.configSha256);
  assert.equal(manifest.compilerSha256, prepared.metadata.compilerSha256);
  assert.equal(manifest.configSha256, prepared.metadata.configSha256);
  function relativeFile(root, relative) {
    assert.ok(typeof relative === 'string' && relative.length > 0 && !relative.includes('\\') && !relative.includes('\0'));
    assert.ok(!path.isAbsolute(relative) && relative.split('/').every(part => part && part !== '.' && part !== '..'));
    const filename = path.join(root, relative);
    assert.ok(within(root, filename) && filename !== root);
    return filename;
  }
  function verifyEntries(root, entries) {
    assert.ok(Array.isArray(entries) && entries.length > 0 && entries.length <= 10000);
    const names = new Set();
    for (const entry of entries) {
      assert.match(entry.sha256, /^[a-f0-9]{64}$/);
      assert.ok(Number.isSafeInteger(entry.bytes) && entry.bytes >= 0);
      const filename = relativeFile(root, entry.path);
      assert.ok(!names.has(entry.path)); names.add(entry.path);
      const bytes = readFile(filename);
      assert.equal(bytes.length, entry.bytes);
      assert.equal(digest(bytes), entry.sha256, 'Compiled startup input or output changed during measurement.');
    }
    return names;
  }
  verifyEntries(repository, manifest.sources);
  verifyEntries(repository, manifest.assets);
  const outputNames = verifyEntries(moduleRoot, manifest.outputs);
  const assetNames = verifyEntries(moduleRoot, manifest.assets);
  const expected = new Set([...outputNames, ...assetNames]);
  assert.equal(expected.size, outputNames.size + assetNames.size);
  function enumerate(directory) {
    assert.ok(readable(directory));
    for (const name of fs.readdirSync(directory)) {
      const filename = path.join(directory, name);
      assert.ok(readable(filename));
      const stat = fs.lstatSync(filename);
      if (stat.isDirectory()) { enumerate(filename); }
      else {
        assert.ok(stat.isFile() && stat.nlink === 1);
        assert.ok(expected.delete(normalized(moduleRoot, filename)), 'Unexpected compiled payload file.');
      }
    }
  }
  enumerate(moduleRoot);
  assert.equal(expected.size, 0);
  for (const [name, entries] of [['source', manifest.sources], ['output', manifest.outputs], ['asset', manifest.assets]]) {
    assert.equal(entries.length, prepared.metadata[name + 'Count']);
    assert.equal(digest(JSON.stringify(entries)), prepared.metadata[name + 'ManifestSha256']);
  }
  assert.equal(manifest.outputs.reduce((sum, output) => sum + output.bytes, 0), prepared.metadata.outputBytes);
  return { passed: true, sourceCount: manifest.sources.length, outputCount: manifest.outputs.length,
    assetCount: manifest.assets.length,
    verifiedFiles: 2 + manifest.sources.length + manifest.outputs.length + 2 * manifest.assets.length };
}
