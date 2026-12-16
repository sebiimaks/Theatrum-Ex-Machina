/* Synthetic encrypted fixtures, created in a separate packaged process before measurement. Never shipped. */
'use strict';
const assert = require('node:assert/strict');
const fixturePaths = require('../bin/native-fixture-paths.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { app, nativeImage } = require('electron');

const send = value => new Promise((resolve, reject) => process.send(value, error => error ? reject(error) : resolve()));
let failing = false;
async function fail(error) {
  if (failing) { return; }
  failing = true;
  // Errors can contain credentials or catalogue values; expose only the fixture line.
  const line = [...(error?.stack ?? '').matchAll(/private-package-memory-seed\.cjs:(\d+):/g)][0]?.[1];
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

async function main() {
  const repository = fs.realpathSync(path.resolve(__dirname, '..'));
  const fixture = process.argv.find(value => value.startsWith('--private-package-fixture='))?.slice('--private-package-fixture='.length);
  fixturePaths.requireRepository(repository);
  assert.ok(fixture && path.dirname(fixture) === path.join(repository, 'tmp') && fs.realpathSync(fixture) === fixture);
  const resources = path.join(fixture, 'Private package fixture.app', 'Contents', 'Resources');
  const archive = path.join(resources, 'payload.asar');
  assert.equal(app.isPackaged, true);
  assert.equal(process.resourcesPath, resources);
  const profile = path.join(fixture, 'seed-profile');
  for (const [key, name] of [['appData', 'app-data'], ['userData', 'user-data'], ['sessionData', 'session-data'],
    ['temp', 'temporary'], ['crashDumps', 'crash-dumps'], ['logs', 'logs'], ['downloads', 'downloads']]) {
    const directory = path.join(profile, name);
    fs.mkdirSync(directory, { recursive: true }); app.setPath(key, directory);
  }
  const temporary = path.join(profile, 'temporary');
  process.env.TMPDIR = temporary; process.env.TMP = temporary; process.env.TEMP = temporary;
  const settings = path.join(profile, 'settings'); fs.mkdirSync(settings, { recursive: true });
  process.env.PORTABLE_EXECUTABLE_DIR = settings;
  delete process.env.THEATRUM_PACKAGED_SMOKE_TEST;
  app.on('window-all-closed', () => undefined);

  await configured;
  const { count, password, marker } = configuration;
  assert.ok(count === 1000 || count === 100000);
  assert.ok(typeof password === 'string' && password.length >= 12 && password.length <= 1024);
  assert.ok(typeof marker === 'string' && marker.length >= 12 && Buffer.byteLength(marker) <= 256);
  await app.whenReady();
  const { PrivateHubStore } = require(path.join(archive, 'node/private-hub-store.js'));
  const { writePrivateHubCatalogue, writePrivateHubPreview } = require(path.join(archive, 'node/private-hub-catalogue.js'));
  const { NewImageElement } = require(path.join(archive, 'interfaces/final-object.interface.js'));
  const { getMediaToolPath } = require(path.join(archive, 'node/media-tool-paths.js'));

  await send({ type: 'stage', stage: 'seed-ordinary' });
  const ordinaryDirectory = path.join(fixture, 'ordinary-hub');
  const ordinarySource = path.join(fixture, 'ordinary-source');
  fs.mkdirSync(ordinaryDirectory); fs.mkdirSync(ordinarySource);
  const ordinary = { addTags: [], removeTags: [], hubName: 'Synthetic', version: 3, numOfFolders: 1,
    inputDirs: { 0: { path: ordinarySource, watch: false } },
    screenshotSettings: { clipHeight: 144, clipSnippetLength: 1, clipSnippets: 0, fixed: true, height: 144, n: 3 },
    images: [{ ...NewImageElement(), hash: 'normal-video', fileName: 'synthetic.mp4', cleanName: 'Synthetic normal video',
      duration: 6, screens: 3, width: 64, height: 36, notes: 'Synthetic ordinary notes', tags: ['Synthetic tag'],
      partialPath: '/', locations: [{ fileName: 'synthetic.mp4', inputSource: 0, partialPath: '/' }] }],
    tagColors: {}, tagDefinitions: ['Synthetic tag'] };
  // Seed the durable schema, omitting renderer-only derived fields as a real save does.
  for (const field of ['durationDisplay', 'fileSizeDisplay', 'index', 'resBucket', 'resolution', 'uuid']) {
    delete ordinary.images[0][field];
  }
  fs.writeFileSync(path.join(ordinaryDirectory, 'Synthetic.scaena'), JSON.stringify(ordinary));
  const thumbnails = path.join(ordinaryDirectory, 'vha-Synthetic', 'thumbnails');
  fs.mkdirSync(thumbnails, { recursive: true });
  const pixels = Buffer.alloc(64 * 36 * 4, 96);
  let ordinaryJpeg;
  try {
    ordinaryJpeg = nativeImage.createFromBitmap(pixels, { width: 64, height: 36 }).toJPEG(80);
    fs.writeFileSync(path.join(thumbnails, 'normal-video.jpg'), ordinaryJpeg);
  } finally { pixels.fill(0); ordinaryJpeg?.fill(0); }

  await send({ type: 'stage', stage: 'seed-private-catalogue' });
  const source = path.join(fixture, 'synthetic-source'); fs.mkdirSync(source);
  const catalogue = { addTags: [], removeTags: [], hubName: marker, version: 3, numOfFolders: 100,
    images: Array.from({ length: count }, (_, index) => ({ ...NewImageElement(), hash: 'startup-video-' + index,
      fileName: 'synthetic-' + index + '.mp4', cleanName: 'Synthetic archive ' + String(index).padStart(6, '0'),
      partialPath: '/folder-' + (index % 100), screens: 3, duration: 120 + index % 3600, width: 1920, height: 1080, fileSize: 10000000 + index,
      locations: [{ inputSource: 0, partialPath: '/folder-' + (index % 100), fileName: 'synthetic-' + index + '.mp4' }],
      birthtime: 1700000000000, mtime: 1700000000000, index, uuid: 'synthetic-' + index,
      tags: ['Synthetic', 'Collection > Group ' + (index % 20)], notes: marker,
      stars: index % 5 ? 0.5 : 5.5, dateAdded: 1700000000000 + index, lastPlayed: index % 3 ? 0 : 1700000000000 + index })),
    inputDirs: { 0: { path: source, watch: false } },
    screenshotSettings: { clipHeight: 144, clipSnippetLength: 1, clipSnippets: 1, fixed: true, height: 144, n: 3 } };
  const catalogueBytes = Buffer.byteLength(JSON.stringify(catalogue));
  const previewCount = Math.min(count, 960);
  const store = await PrivateHubStore.create(path.join(fixture, 'encrypted-hub'), password);
  let jpeg;
  let thumbnailBytes;
  try {
    await writePrivateHubCatalogue(store, catalogue);
    await send({ type: 'stage', stage: 'seed-private-previews' });
    const ffmpeg = getMediaToolPath('ffmpeg');
    assert.equal(ffmpeg, path.join(resources, 'media-tools', 'ffmpeg'));
    assert.equal(fs.realpathSync(ffmpeg), ffmpeg);
    const encoded = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'testsrc2=size=256x144', '-frames:v', '1', '-threads', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1'],
    { cwd: repository, timeout: 15000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    const comment = Buffer.from(marker); const header = Buffer.alloc(4);
    try {
      assert.equal(encoded.status, 0);
      assert.equal(encoded.stdout.readUInt16BE(0), 0xffd8);
      header.writeUInt16BE(0xfffe); header.writeUInt16BE(comment.length + 2, 2);
      jpeg = Buffer.concat([encoded.stdout.subarray(0, 2), header, comment, encoded.stdout.subarray(2)]);
    } finally { comment.fill(0); header.fill(0); encoded.stdout?.fill(0); encoded.stderr?.fill(0); }
    thumbnailBytes = jpeg.length;
    for (let index = 0; index < previewCount; index++) {
      await writePrivateHubPreview(store, 'thumbnail', 'startup-video-' + index, jpeg);
    }
    const activation = Buffer.from(JSON.stringify({ format: 'theatrum-private-hub-activation', version: 1, hubId: store.hubId }));
    try { await store.writeNewRecord('session:activation', activation); } finally { activation.fill(0); }
  } finally { jpeg?.fill(0); await store.lock(); }
  await send({ type: 'complete', metrics: { count, previewCount, catalogueBytes, thumbnailBytes } });
  app.exit(0);
}
main().catch(fail);
