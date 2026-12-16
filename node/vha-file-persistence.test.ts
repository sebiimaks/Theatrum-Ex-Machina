import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';

import type { FinalObject, ImageElement } from '../interfaces/final-object.interface';
import { NewImageElement } from '../interfaces/final-object.interface';
import {
  CATALOGUE_FILE_MAX_BYTES,
  CatalogueRecoveryChangedError,
  parseVhaJson,
  readVhaFileWithBackup,
  recoverVhaFileFromBackup,
  writeJsonAtomically,
  writeVhaJsonAtomically,
  writeVhaJsonExclusively,
} from './vha-file-persistence.ts';
import * as persistence from './vha-file-persistence.ts';
import { insertTemporaryFields, insertTemporaryFieldsSingle, writeVhaFileToDisk } from './main-support';
import { withThumbnailRefreshId } from './thumbnail-count';
import { createTheatrumMediaUrl } from '../interfaces/theatrum-protocol';

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theatrum-ex-machina-persistence-'));
  temporaryDirectories.push(directory);
  return directory;
}

function createCatalogue(hubName: string): FinalObject {
  return {
    addTags: [],
    hubName,
    images: [],
    inputDirs: {
      0: {
        path: '/videos',
        watch: false,
      },
    },
    numOfFolders: 0,
    removeTags: [],
    screenshotSettings: {
      clipHeight: 144,
      clipSnippetLength: 1,
      clipSnippets: 0,
      fixed: true,
      height: 288,
      n: 10,
    },
    version: 3,
  };
}

function createMultiLocationEntry(): ImageElement {
  return {
    ...NewImageElement(),
    cleanName: 'Shared video',
    dateAdded: 1_700_000_000_123,
    fileName: 'shared.mp4',
    hash: 'shared-hash',
    inputSource: 0,
    locations: [
      {
        fileName: 'shared.mp4',
        inputSource: 0,
        partialPath: '/Camera',
      },
      {
        fileName: 'shared.mp4',
        inputSource: 1,
        partialPath: '/Library/Camera',
      },
    ],
    notes: 'Preserve this note',
    partialPath: '/Camera',
    tags: ['camera'],
    timesPlayed: 7,
  };
}

function writeCatalogue(catalogue: FinalObject, cataloguePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    writeVhaFileToDisk(catalogue, cataloguePath, (error?: Error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

afterEach(() => {
  temporaryDirectories.splice(0).forEach((directory: string) => {
    fs.rmSync(directory, { force: true, recursive: true });
  });
});

test('identical videos, single imports and reopened catalogues have distinct temporary preview identities', () => {
  const stored = { ...createMultiLocationEntry(), uuid: 'legacy-id' };
  const rows = insertTemporaryFields([structuredClone(stored), structuredClone(stored)]);
  const imported = insertTemporaryFieldsSingle(structuredClone(stored));
  const [reopened] = insertTemporaryFields([structuredClone(stored)]);
  const all = [...rows, imported, reopened];
  const urls = all.map(row => new URL(createTheatrumMediaUrl('thumbnails', row.hash, false, row.uuid)));

  assert.deepEqual(rows.map(row => row.index), [0, 1]);
  assert.equal(new Set(urls.map(url => url.search)).size, all.length);
  for (const [index, row] of all.entries()) {
    assert.ok(row.uuid && row.uuid !== stored.uuid);
    assert.equal(urls[index].pathname, '/media/thumbnails/shared-hash.jpg');
    assert.equal(urls[index].searchParams.get('v'), row.uuid);
    assert.deepEqual(row.locations, stored.locations);
  }
  assert.notEqual(withThumbnailRefreshId(rows[0].uuid, 'thumbnail', 42),
    withThumbnailRefreshId(rows[1].uuid, 'thumbnail', 42));
});

test('preparing a gallery row does not traverse notes or tags for its identity', () => {
  const video = { ...NewImageElement(), duration: 70, width: 1920, height: 1080 };
  for (const field of ['notes', 'tags']) {
    Object.defineProperty(video, field, {
      enumerable: true,
      get: () => assert.fail('Unexpected metadata read during gallery preparation'),
    });
  }
  const prepared = insertTemporaryFieldsSingle(video);
  assert.equal(prepared.durationDisplay, '01:10');
  assert.equal(prepared.resolution, '1080');
  assert.ok(prepared.uuid);
});

test('saving an opened catalogue leaves its temporary gallery identifiers out of the file', async () => {
  const file = path.join(createTemporaryDirectory(), 'identities.scaena');
  const catalogue = createCatalogue('Temporary IDs');
  catalogue.images = insertTemporaryFields([createMultiLocationEntry()]);
  const id = catalogue.images[0].uuid;
  await writeCatalogue(catalogue, file);
  const saved = (await readVhaFileWithBackup(file)).finalObject.images[0];
  assert.equal('uuid' in saved, false);
  assert.equal(saved.hash, 'shared-hash');
  assert.ok(id);
});

test('loads a valid legacy catalogue without consulting the backup', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'legacy.vha2');
  fs.writeFileSync(cataloguePath, JSON.stringify(createCatalogue('Primary')));
  fs.writeFileSync(cataloguePath + '.bak', 'invalid backup');

  const result = await readVhaFileWithBackup(cataloguePath);

  assert.equal(result.source, 'primary');
  assert.equal(result.finalObject?.hubName, 'Primary');
  assert.equal(result.raw, fs.readFileSync(cataloguePath, 'utf8'));
});

test('returns the exact validated backup contents without changing either legacy file', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'legacy.vha2');
  const invalidPrimary = '{';
  const backup = JSON.stringify(createCatalogue('Backup'));
  fs.writeFileSync(cataloguePath, invalidPrimary);
  fs.writeFileSync(cataloguePath + '.bak', backup);

  const result = await readVhaFileWithBackup(cataloguePath);

  assert.equal(result.source, 'backup');
  assert.equal(result.raw, backup);
  assert.equal(fs.readFileSync(cataloguePath, 'utf8'), invalidPrimary);
  assert.equal(fs.readFileSync(cataloguePath + '.bak', 'utf8'), backup);
});

test('rejects an oversized primary catalogue before reading it and safely uses a valid backup', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'oversized.scaena');
  fs.closeSync(fs.openSync(cataloguePath, 'w'));
  fs.truncateSync(cataloguePath, CATALOGUE_FILE_MAX_BYTES + 1);
  const backup = JSON.stringify(createCatalogue('Bounded Backup'));
  fs.writeFileSync(cataloguePath + '.bak', backup);

  const result = await readVhaFileWithBackup(cataloguePath);

  assert.equal(result.source, 'backup');
  assert.equal(result.finalObject?.hubName, 'Bounded Backup');
  assert.match(result.primaryError?.message || '', /256 MiB safety limit/);
});

test('bounds both catalogue writers by UTF-8 bytes before rotating a backup or creating files', async (t) => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'bounded.scaena');
  const duplicate = path.join(directory, 'duplicate.scaena');
  const valid = JSON.stringify(createCatalogue('Original'));
  const backup = JSON.stringify(createCatalogue('Backup'));
  fs.writeFileSync(primary, valid);
  fs.writeFileSync(primary + '.bak', backup);

  // Scale only the test process's CommonJS module constant. This exercises the
  // real read, write and recovery checks without allocating a 256 MiB string.
  const normalLimit = CATALOGUE_FILE_MAX_BYTES;
  assert.equal(normalLimit, 256 * 1024 * 1024);
  const exact = JSON.stringify({ ...createCatalogue('Boundary'), addTags: ['中文'] });
  const limit = Buffer.byteLength(exact, 'utf8');
  const over = exact.replace('中文', '中文x');
  assert.equal(Buffer.byteLength(over), limit + 1);
  assert.ok(over.length < limit);
  Object.defineProperty(persistence, 'CATALOGUE_FILE_MAX_BYTES', { value: limit });
  t.after(() => Object.defineProperty(persistence, 'CATALOGUE_FILE_MAX_BYTES', { value: normalLimit }));

  const message = new RegExp(`${limit + 1} bytes.*safety limit`);
  await assert.rejects(writeVhaJsonAtomically(primary, over), message);
  await assert.rejects(writeVhaJsonExclusively(duplicate, over), message);
  assert.throws(() => parseVhaJson(Buffer.from(over)), message);
  assert.equal(fs.readFileSync(primary, 'utf8'), valid);
  assert.equal(fs.readFileSync(primary + '.bak', 'utf8'), backup);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['bounded.scaena', 'bounded.scaena.bak']);

  await writeVhaJsonAtomically(primary, exact);
  await writeVhaJsonExclusively(duplicate, exact);
  assert.equal((await readVhaFileWithBackup(primary)).raw, exact);
  assert.equal((await readVhaFileWithBackup(duplicate)).raw, exact);
  assert.equal(fs.readFileSync(primary + '.bak', 'utf8'), valid);
});

test('refuses an oversized recovery before copying or replacing a damaged primary', async () => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'bounded.scaena');
  fs.writeFileSync(primary, '{');
  fs.writeFileSync(primary + '.bak', '');
  fs.truncateSync(primary + '.bak', CATALOGUE_FILE_MAX_BYTES + 1);
  const review = await readVhaFileWithBackup(primary);
  await assert.rejects(recoverVhaFileFromBackup(primary, review), /256 MiB safety limit/);
  assert.equal(fs.readFileSync(primary, 'utf8'), '{');
  assert.equal(fs.statSync(primary + '.bak').size, CATALOGUE_FILE_MAX_BYTES + 1);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['bounded.scaena', 'bounded.scaena.bak']);
});

const posixOnly = { skip: process.platform === 'win32' };
function fileMode(filePath: string): number {
  return fs.statSync(filePath).mode & 0o777;
}

test('new files, replacements, settings and rotated backups stay private under a permissive umask', posixOnly, async () => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'private.scaena');
  const settings = path.join(directory, 'settings.json');
  const duplicate = path.join(directory, 'copy.scaena');
  const original = JSON.stringify(createCatalogue('Original'));
  const umask = process.umask(0);
  try {
    await writeVhaJsonAtomically(primary, original);
    await writeVhaJsonExclusively(duplicate, original);
    await writeJsonAtomically(settings, '{}');
    for (const file of [primary, duplicate, settings]) {
      assert.equal(fileMode(file), 0o600);
    }
    fs.writeFileSync(primary + '.bak', '{}', { mode: 0o666 });
    await writeVhaJsonAtomically(primary, JSON.stringify(createCatalogue('Replacement')));
    await writeJsonAtomically(settings, '{"changed":true}');
    for (const file of [primary, primary + '.bak', settings]) {
      assert.equal(fileMode(file), 0o600);
    }
    assert.equal(fs.readFileSync(primary + '.bak', 'utf8'), original);
  } finally {
    process.umask(umask);
  }
});

test('preserves intended primary sharing only after publication and leaves backups private', posixOnly, async (t) => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'shared.scaena');
  fs.writeFileSync(primary, JSON.stringify(createCatalogue('Shared')));
  fs.chmodSync(primary, 0o660);
  const rename = fs.promises.rename;
  const stages: number[] = [];
  t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    stages.push(fileMode(from));
    await rename(from, to);
  });
  await writeVhaJsonAtomically(primary, JSON.stringify(createCatalogue('Updated')));
  assert.deepEqual(stages, [0o600, 0o600]);
  assert.equal(fileMode(primary), 0o660);
  assert.equal(fileMode(primary + '.bak'), 0o600);
  fs.chmodSync(primary, 0o400);
  await writeVhaJsonAtomically(primary, JSON.stringify(createCatalogue('Again')));
  assert.equal(fileMode(primary), 0o400);
});

test('a failed permission restore leaves the committed catalogue private and reports a successful save', posixOnly, async (t) => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'shared.scaena');
  const updated = JSON.stringify(createCatalogue('Updated'));
  fs.writeFileSync(primary, JSON.stringify(createCatalogue('Shared')));
  fs.chmodSync(primary, 0o660);

  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (String(args[0]).startsWith(primary + '.tmp-')) {
      t.mock.method(handle, 'chmod', async () => { throw new Error('Permissions unavailable'); });
    }
    return handle;
  });
  const warning = t.mock.method(console, 'warn', () => undefined);
  await writeVhaJsonAtomically(primary, updated);
  assert.equal(warning.mock.callCount(), 1);
  assert.equal(fs.readFileSync(primary, 'utf8'), updated);
  assert.equal(fileMode(primary), 0o600);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['shared.scaena', 'shared.scaena.bak']);
});

test('refuses to publish staged data that has changed even if the replacement JSON is valid', async (t) => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'staging.scaena');
  const original = JSON.stringify(createCatalogue('Original'));
  const changed = Buffer.from(JSON.stringify(createCatalogue('Modified')));
  assert.equal(Buffer.byteLength(original), changed.length);

  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (String(args[0]).startsWith(primary + '.tmp-')) {
      const sync = handle.sync.bind(handle);
      t.mock.method(handle, 'sync', async () => {
        await handle.write(changed, 0, changed.length, 0);
        await sync();
      });
    }
    return handle;
  });
  await assert.rejects(writeVhaJsonAtomically(primary, original), /did not match/);
  await assert.rejects(writeVhaJsonExclusively(primary, original), /did not match/);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('checks private write-only settings via the original descriptor without adding read access', posixOnly, async () => {
  const directory = createTemporaryDirectory();
  const settings = path.join(directory, 'settings.json');
  fs.writeFileSync(settings, '{}');
  fs.chmodSync(settings, 0o200);
  await writeJsonAtomically(settings, '{"changed":true}');
  assert.equal(fileMode(settings), 0o200);
  fs.chmodSync(settings, 0o600);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"changed":true}');
});

test('validates a multi-byte character crossing a staged read boundary and retains the BOM', async () => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'unicode.scaena');
  const json = '\uFEFF' + JSON.stringify({ ...createCatalogue('Unicode'), addTags: ['marker'] });
  const padding = (256 * 1024) - Buffer.byteLength(json.slice(0, json.indexOf('marker'))) - 1;
  const content = json.replace('marker', 'a'.repeat(padding) + '🎬');
  await writeVhaJsonAtomically(primary, content);
  assert.equal((await readVhaFileWithBackup(primary)).raw, content);
});

test('a failed publication leaves the prior file intact and the recovery file private', posixOnly, async (t) => {
  const directory = createTemporaryDirectory();
  const primary = path.join(directory, 'shared.scaena');
  const original = JSON.stringify(createCatalogue('Original'));
  const updated = JSON.stringify(createCatalogue('Updated'));
  fs.writeFileSync(primary, original);
  fs.chmodSync(primary, 0o664);
  const rename = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (to === primary) { throw new Error('Publication interrupted'); }
    await rename(from, to);
  });
  await assert.rejects(writeVhaJsonAtomically(primary, updated), /Publication interrupted/);
  const retained = fs.readdirSync(directory).find(name => name.includes('.failed-'));
  assert.ok(retained);
  assert.equal(fileMode(path.join(directory, retained)), 0o600);
  assert.equal(fs.readFileSync(path.join(directory, retained), 'utf8'), updated);
  assert.equal(fs.readFileSync(primary, 'utf8'), original);
  assert.equal(fileMode(primary), 0o664);
});

test('the exclusive fallback keeps permissions private and never overwrites another file', async (t) => {
  const directory = createTemporaryDirectory();
  const duplicate = path.join(directory, 'duplicate.scaena');
  const original = JSON.stringify(createCatalogue('Original'));
  t.mock.method(fs.promises, 'link', async () => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
  });
  await writeVhaJsonExclusively(duplicate, original);
  if (process.platform !== 'win32') { assert.equal(fileMode(duplicate), 0o600); }
  await assert.rejects(writeVhaJsonExclusively(duplicate, JSON.stringify(createCatalogue('Another'))), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(duplicate, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(directory), ['duplicate.scaena']);
});

test('rejects catalogues with an unreasonable number of configured source folders', () => {
  const catalogue = createCatalogue('Too Many Sources');
  catalogue.inputDirs = Object.fromEntries(
    Array.from({ length: 4097 }, (_, index) => [index, { path: `/videos/${index}`, watch: false }]),
  );

  assert.throws(
    () => parseVhaJson(JSON.stringify(catalogue)),
    /too many video folder entries/,
  );
});

test('publishes a validated new catalogue exclusively without a backup or replacement', async () => {
  const directory = createTemporaryDirectory();
  const destination = path.join(directory, 'duplicate.scaena');
  const firstJson = JSON.stringify(createCatalogue('First'));
  const secondJson = JSON.stringify(createCatalogue('Second'));

  await writeVhaJsonExclusively(destination, firstJson);

  assert.equal(fs.readFileSync(destination, 'utf8'), firstJson);
  assert.equal(fs.existsSync(destination + '.bak'), false);
  await assert.rejects(
    writeVhaJsonExclusively(destination, secondJson),
    (error: NodeJS.ErrnoException) => error.code === 'EEXIST',
  );
  assert.equal(fs.readFileSync(destination, 'utf8'), firstJson);
  assert.equal(fs.existsSync(destination + '.bak'), false);
});

test('preserves Date Added while legacy entries remain valid without it', () => {
  const catalogue = createCatalogue('Date Added');
  const datedEntry = NewImageElement();
  datedEntry.dateAdded = 1_700_000_000_123;
  const legacyEntry = NewImageElement();
  catalogue.images = [datedEntry, legacyEntry];

  const parsed = parseVhaJson(JSON.stringify(catalogue));

  assert.equal(parsed.images[0].dateAdded, 1_700_000_000_123);
  assert.equal(parsed.images[1].dateAdded, undefined);
});

test('rejects a catalogue hub name that could escape its generated asset directory', () => {
  for (const unsafeHubName of ['../outside', 'nested/catalogue', 'nested\\catalogue', '.', '..']) {
    assert.throws(
      () => parseVhaJson(JSON.stringify(createCatalogue(unsafeHubName))),
      /valid hub name/,
      unsafeHubName,
    );
  }
});

test('round-trips persistent tag definitions that are not assigned to videos', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'tag-definitions.scaena');
  const catalogue = createCatalogue('Tag Definitions');
  catalogue.tagDefinitions = [
    'Camera',
    'Camera > Rangefinder',
    'Unassigned',
  ];

  await writeCatalogue(catalogue, cataloguePath);
  const reloaded = await readVhaFileWithBackup(cataloguePath);

  assert.equal(reloaded.source, 'primary');
  assert.deepEqual(reloaded.finalObject?.tagDefinitions, catalogue.tagDefinitions);
  assert.deepEqual(reloaded.finalObject?.images, []);
});

test('keeps legacy catalogues valid without tag definitions and rejects malformed registries', () => {
  const legacyCatalogue = createCatalogue('Legacy Tags');
  assert.equal(parseVhaJson(JSON.stringify(legacyCatalogue)).tagDefinitions, undefined);

  const malformedCatalogue = createCatalogue('Malformed Tags') as unknown as Record<string, unknown>;
  malformedCatalogue.tagDefinitions = ['valid', 42];
  assert.throws(
    () => parseVhaJson(JSON.stringify(malformedCatalogue)),
    /invalid tag definitions/,
  );
});

test('round-trips normalized ignored source subdirectories while legacy sources remain valid', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'ignored-subdirectories.scaena');
  const catalogue = createCatalogue('Ignored Subdirectories');
  catalogue.inputDirs[0].ignoredSubdirectories = [
    '/Camera/Canon',
    'Archive/Old',
    'Camera',
    'Archive',
  ];

  await writeCatalogue(catalogue, cataloguePath);
  const reloaded = await readVhaFileWithBackup(cataloguePath);

  assert.deepEqual(reloaded.finalObject?.inputDirs[0].ignoredSubdirectories, ['Archive', 'Camera']);
  const legacy = createCatalogue('Legacy Source');
  assert.equal(parseVhaJson(JSON.stringify(legacy)).inputDirs[0].ignoredSubdirectories, undefined);
});

test('rejects malformed ignored source subdirectories atomically', () => {
  const malformedValues: unknown[] = [
    'Camera',
    ['/'],
    ['Camera/../Private'],
    [42],
  ];

  malformedValues.forEach((ignoredSubdirectories: unknown) => {
    const source = createCatalogue('Malformed Ignored Folders');
    const catalogue = {
      ...source,
      inputDirs: { 0: { ...source.inputDirs[0], ignoredSubdirectories } },
    };
    assert.throws(
      () => parseVhaJson(JSON.stringify(catalogue)),
      /invalid ignored subdirectories/,
    );
  });
});

test('preserves temporarily missing entries and their user metadata', () => {
  const catalogue = createCatalogue('Temporarily Offline');
  const missingEntry = NewImageElement();
  missingEntry.dateAdded = 1_700_000_000_123;
  missingEntry.missing = true;
  missingEntry.notes = 'Do not discard this note';
  missingEntry.tags = ['important'];
  catalogue.images = [missingEntry];

  const parsed = parseVhaJson(JSON.stringify(catalogue));

  assert.equal(parsed.images[0].missing, true);
  assert.equal(parsed.images[0].notes, 'Do not discard this note');
  assert.deepEqual(parsed.images[0].tags, ['important']);
  assert.equal(parsed.images[0].dateAdded, 1_700_000_000_123);
});

test('actual catalogue save and reload retains temporarily missing metadata', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'temporarily-offline.scaena');
  const catalogue = createCatalogue('Temporarily Offline Round Trip');
  const missingEntry = NewImageElement();
  missingEntry.dateAdded = 1_700_000_000_123;
  missingEntry.fileName = 'offline.mp4';
  missingEntry.inputSource = 0;
  missingEntry.missing = true;
  missingEntry.notes = 'Preserve through the real save path';
  missingEntry.partialPath = '/folder';
  missingEntry.tags = ['important'];
  catalogue.images = [missingEntry];

  await writeCatalogue(catalogue, cataloguePath);
  const reloaded = await readVhaFileWithBackup(cataloguePath);

  assert.equal(reloaded.source, 'primary');
  assert.equal(reloaded.finalObject?.images.length, 1);
  assert.equal(reloaded.finalObject?.images[0].missing, true);
  assert.equal(reloaded.finalObject?.images[0].notes, 'Preserve through the real save path');
  assert.deepEqual(reloaded.finalObject?.images[0].tags, ['important']);
  assert.equal(reloaded.finalObject?.images[0].dateAdded, 1_700_000_000_123);
});

test('round-trips one logical video with two configured source locations', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'overlapping-sources.scaena');
  const catalogue = createCatalogue('Overlapping Sources');
  catalogue.inputDirs[1] = { path: '/library', watch: false };
  catalogue.images = [createMultiLocationEntry()];

  await writeCatalogue(catalogue, cataloguePath);
  const reloaded = await readVhaFileWithBackup(cataloguePath);
  const entry = reloaded.finalObject?.images[0];

  assert.equal(reloaded.source, 'primary');
  assert.equal(reloaded.finalObject?.images.length, 1);
  assert.equal(entry?.notes, 'Preserve this note');
  assert.deepEqual(entry?.tags, ['camera']);
  assert.equal(entry?.dateAdded, 1_700_000_000_123);
  assert.equal(entry?.locations?.length, 2);
});

test('removing the preferred source promotes a configured location without losing metadata', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'promoted-source.scaena');
  const catalogue = createCatalogue('Promoted Source');
  catalogue.inputDirs[1] = { path: '/library', watch: false };
  catalogue.images = [createMultiLocationEntry()];
  delete catalogue.inputDirs[0];

  await writeCatalogue(catalogue, cataloguePath);
  const reloaded = await readVhaFileWithBackup(cataloguePath);
  const entry = reloaded.finalObject?.images[0];

  assert.equal(entry?.inputSource, 1);
  assert.equal(entry?.partialPath, '/Library/Camera');
  assert.equal(entry?.notes, 'Preserve this note');
  assert.deepEqual(entry?.tags, ['camera']);
  assert.equal(entry?.timesPlayed, 7);
  assert.deepEqual(entry?.locations, [{
    fileName: 'shared.mp4',
    inputSource: 1,
    partialPath: '/Library/Camera',
  }]);
});

test('filters a logical video only after its last configured source is removed', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'no-sources.scaena');
  const catalogue = createCatalogue('No Sources');
  catalogue.inputDirs[1] = { path: '/library', watch: false };
  catalogue.images = [createMultiLocationEntry()];
  catalogue.inputDirs = {};

  await writeCatalogue(catalogue, cataloguePath);
  const reloaded = await readVhaFileWithBackup(cataloguePath);

  assert.deepEqual(reloaded.finalObject?.images, []);
});

test('rejects malformed authoritative source-location records atomically', () => {
  const malformedCatalogues: FinalObject[] = [];
  const makeCatalogue = (): FinalObject => {
    const catalogue = createCatalogue('Malformed Locations');
    catalogue.inputDirs[1] = { path: '/library', watch: false };
    catalogue.images = [createMultiLocationEntry()];
    return catalogue;
  };

  const nonArray = makeCatalogue();
  (nonArray.images[0] as unknown as { locations: unknown }).locations = 'invalid';
  malformedCatalogues.push(nonArray);

  const empty = makeCatalogue();
  empty.images[0].locations = [];
  malformedCatalogues.push(empty);

  const duplicate = makeCatalogue();
  duplicate.images[0].locations?.push({
    fileName: 'shared.mp4',
    inputSource: 0,
    partialPath: '/Camera',
  });
  malformedCatalogues.push(duplicate);

  const mismatch = makeCatalogue();
  mismatch.images[0].partialPath = '/Wrong';
  malformedCatalogues.push(mismatch);

  const unavailableAggregate = makeCatalogue();
  unavailableAggregate.images[0].missing = true;
  malformedCatalogues.push(unavailableAggregate);

  const absentSource = makeCatalogue();
  delete absentSource.inputDirs[1];
  malformedCatalogues.push(absentSource);

  const traversal = makeCatalogue();
  traversal.images[0].locations[1].partialPath = '/../escape';
  malformedCatalogues.push(traversal);

  const absentLegacySource = makeCatalogue();
  delete absentLegacySource.images[0].locations;
  absentLegacySource.images[0].inputSource = 9;
  malformedCatalogues.push(absentLegacySource);

  malformedCatalogues.forEach((catalogue: FinalObject) => {
    assert.throws(
      () => parseVhaJson(JSON.stringify(catalogue)),
      /invalid media locations/,
    );
  });
});

test('rejects non-canonical configured source keys', () => {
  const catalogue = createCatalogue('Invalid Source Key') as unknown as Record<string, unknown>;
  catalogue.inputDirs = {
    '01': { path: '/videos', watch: false },
  };
  assert.throws(
    () => parseVhaJson(JSON.stringify(catalogue)),
    /invalid video folder key/,
  );
});

test('rejects malformed missing-file state instead of treating it inconsistently', () => {
  const catalogue = createCatalogue('Malformed Missing State');
  const malformedEntry = NewImageElement() as unknown as Record<string, unknown>;
  malformedEntry.missing = 'yes';
  catalogue.images = [malformedEntry as unknown as ReturnType<typeof NewImageElement>];

  assert.throws(
    () => parseVhaJson(JSON.stringify(catalogue)),
    /invalid missing-file state/,
  );
});

test('identifies the catalogue entry that prevents a safe save', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'invalid-location.scaena');
  const catalogue = createCatalogue('Invalid legacy location');
  const deletedEntry = NewImageElement();
  deletedEntry.fileName = 'deleted-before-invalid.mp4';
  deletedEntry.hash = 'deleted-location-hash';
  deletedEntry.inputSource = 0;
  deletedEntry.partialPath = '/Camera';
  deletedEntry.deleted = true;
  deletedEntry.index = 0;
  const malformedEntry = NewImageElement();
  malformedEntry.cleanName = 'Recoverable title';
  malformedEntry.fileName = '';
  malformedEntry.hash = 'invalid-location-hash';
  malformedEntry.index = 1;
  malformedEntry.inputSource = 0;
  malformedEntry.partialPath = '/Camera';
  catalogue.images = [deletedEntry, malformedEntry];

  await assert.rejects(
    writeCatalogue(catalogue, cataloguePath),
    /Catalogue entry 2 “Recoverable title” has invalid media location data\. The media location file name is invalid\./,
  );
  assert.equal(fs.existsSync(cataloguePath), false);
});

test('offers a valid backup for an empty primary catalogue', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'empty.scaena');
  fs.writeFileSync(cataloguePath, '');
  fs.writeFileSync(cataloguePath + '.bak', JSON.stringify(createCatalogue('Backup')));

  const result = await readVhaFileWithBackup(cataloguePath);

  assert.equal(result.source, 'backup');
  assert.equal(result.finalObject?.hubName, 'Backup');
  assert.equal(fs.readFileSync(cataloguePath, 'utf8'), '');
});

test('offers a valid backup for a truncated primary catalogue', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'truncated.scaena');
  fs.writeFileSync(cataloguePath, '{"hubName":"Incomplete"');
  fs.writeFileSync(cataloguePath + '.bak', JSON.stringify(createCatalogue('Backup')));

  const result = await readVhaFileWithBackup(cataloguePath);

  assert.equal(result.source, 'backup');
  assert.equal(result.finalObject?.hubName, 'Backup');
});

test('returns a controlled invalid result when neither file is usable', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'invalid.scaena');
  fs.writeFileSync(cataloguePath, '');
  fs.writeFileSync(cataloguePath + '.bak', '{');

  const result = await readVhaFileWithBackup(cataloguePath);

  assert.equal(result.source, 'invalid');
  assert.ok(result.primaryError);
  assert.ok(result.backupError);
});

test('rejects syntactically valid JSON with an invalid catalogue structure', () => {
  assert.throws(
    () => parseVhaJson('{"hubName":"Missing fields"}'),
    /images list/,
  );
});

test('serializes rapid writes and keeps the prior valid catalogue as backup', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'queued.scaena');
  fs.writeFileSync(cataloguePath, JSON.stringify(createCatalogue('Original')));

  const firstWrite = writeVhaJsonAtomically(cataloguePath, JSON.stringify(createCatalogue('First')));
  const secondWrite = writeVhaJsonAtomically(cataloguePath, JSON.stringify(createCatalogue('Second')));
  await Promise.all([firstWrite, secondWrite]);

  assert.equal(parseVhaJson(fs.readFileSync(cataloguePath)).hubName, 'Second');
  assert.equal(parseVhaJson(fs.readFileSync(cataloguePath + '.bak')).hubName, 'First');
});

test('recovers a backup without preserving a misleading empty corrupt file', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'recover.scaena');
  fs.writeFileSync(cataloguePath, '');
  fs.writeFileSync(cataloguePath + '.bak', JSON.stringify(createCatalogue('Recovered')));

  const review = await readVhaFileWithBackup(cataloguePath);
  const result = await recoverVhaFileFromBackup(cataloguePath, review);

  assert.equal(result.finalObject.hubName, 'Recovered');
  assert.equal(result.corruptPath, undefined);
  assert.equal(parseVhaJson(fs.readFileSync(cataloguePath)).hubName, 'Recovered');
  assert.equal(parseVhaJson(fs.readFileSync(cataloguePath + '.bak')).hubName, 'Recovered');
});

test('preserves a non-empty malformed primary before recovering its backup', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'recover-malformed.scaena');
  const malformedCatalogue = '{"hubName":"Incomplete"';
  fs.writeFileSync(cataloguePath, malformedCatalogue);
  fs.writeFileSync(cataloguePath + '.bak', JSON.stringify(createCatalogue('Recovered')));

  const review = await readVhaFileWithBackup(cataloguePath);
  const result = await recoverVhaFileFromBackup(cataloguePath, review);

  assert.ok(result.corruptPath);
  if (process.platform !== 'win32') {
    assert.equal(fileMode(result.corruptPath), 0o600);
    assert.equal(fileMode(cataloguePath), 0o600);
  }
  assert.equal(fs.readFileSync(result.corruptPath, 'utf8'), malformedCatalogue);
  assert.equal(parseVhaJson(fs.readFileSync(cataloguePath)).hubName, 'Recovered');
});

for (const change of ['repaired', 'replaced backup', 'altered damage', 'appeared', 'disappeared'] as const) {
  test(`declines stale recovery after a change during confirmation (${change})`, async () => {
    const directory = createTemporaryDirectory();
    const file = path.join(directory, 'shared.scaena');
    const backup = file + '.bak';
    if (change !== 'appeared') { fs.writeFileSync(file, '{'); }
    fs.writeFileSync(backup, JSON.stringify(createCatalogue('Backup')));
    const review = await readVhaFileWithBackup(file);
    assert.equal(review.source, 'backup');

    if (change === 'replaced backup') {
      fs.writeFileSync(backup, JSON.stringify(createCatalogue('Edited')));
    } else if (change === 'disappeared') {
      fs.unlinkSync(file);
    } else {
      fs.writeFileSync(file, change === 'altered damage' ? '{"new":' : JSON.stringify(createCatalogue('Repaired')));
    }
    const snapshot = () => fs.readdirSync(directory).sort().map(name => [name, fs.readFileSync(path.join(directory, name))]);
    const before = snapshot();
    await assert.rejects(recoverVhaFileFromBackup(file, review), /changed/);
    assert.deepEqual(snapshot(), before);
  });
}

test('does not offer a symbolic link as a writable recovery backup', posixOnly, async () => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'linked.scaena');
  const target = path.join(directory, 'other.scaena');
  fs.writeFileSync(file, '{');
  fs.writeFileSync(target, JSON.stringify(createCatalogue('Other')));
  fs.symlinkSync(target, file + '.bak');

  const review = await readVhaFileWithBackup(file);
  assert.equal(review.source, 'invalid');
  assert.match(review.backupError?.message || '', /symbolic link/);
  assert.equal(review.recoveryFiles, undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  assert.ok(fs.lstatSync(file + '.bak').isSymbolicLink());
});

test('legacy read-only access can use a linked backup without authorising recovery', posixOnly, async () => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'linked.vha2');
  const target = path.join(directory, 'legacy-backup');
  fs.writeFileSync(file, '{');
  fs.writeFileSync(target, JSON.stringify(createCatalogue('Legacy')));
  fs.symlinkSync(target, file + '.bak');

  const read = await readVhaFileWithBackup(file, 'read-only');
  assert.equal(read.source, 'backup');
  assert.equal(read.finalObject?.hubName, 'Legacy');
  assert.equal(read.recoveryFiles, undefined);
  await assert.rejects(recoverVhaFileFromBackup(file, read), CatalogueRecoveryChangedError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  assert.ok(fs.lstatSync(file + '.bak').isSymbolicLink());
});

test('detects different damaged contents when file size and reported timestamps match', async () => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'coarse-time.scaena');
  fs.writeFileSync(file, '{"v":1');
  fs.writeFileSync(file + '.bak', JSON.stringify(createCatalogue('Backup')));
  const review = await readVhaFileWithBackup(file);
  assert.ok(review.recoveryFiles?.primary);
  fs.writeFileSync(file, '{"v":2');
  // A second edit in the same filesystem clock tick has identical stat fields.
  review.recoveryFiles.primary = fs.statSync(file);
  await assert.rejects(recoverVhaFileFromBackup(file, review), CatalogueRecoveryChangedError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"v":2');
  assert.deepEqual(fs.readdirSync(directory).sort(), ['coarse-time.scaena', 'coarse-time.scaena.bak']);
});

test('failed exclusive recovery leaves a concurrent replacement intact on shares without links', posixOnly, async (t) => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'fallback.scaena');
  const repair = JSON.stringify(createCatalogue('Repaired'));
  fs.writeFileSync(file + '.bak', JSON.stringify(createCatalogue('Backup')));
  const review = await readVhaFileWithBackup(file);
  t.mock.method(fs.promises, 'link', async () => {
    throw Object.assign(new Error('No hard links'), { code: 'ENOTSUP' });
  });
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[0] === file) {
      t.mock.method(handle, 'sync', async () => {
        fs.writeFileSync(file + '.repair', repair);
        fs.renameSync(file + '.repair', file);
        throw new Error('Sync failed');
      });
    }
    return handle;
  });
  await assert.rejects(recoverVhaFileFromBackup(file, review), /Sync failed|changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), repair);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['fallback.scaena', 'fallback.scaena.bak']);
});

test('rechecks the files before retrying a busy recovery rename', async (t) => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'busy.scaena');
  const repaired = JSON.stringify(createCatalogue('Repaired'));
  const backup = JSON.stringify(createCatalogue('Backup'));
  fs.writeFileSync(file, '');
  fs.writeFileSync(file + '.bak', backup);
  const review = await readVhaFileWithBackup(file);
  const rename = fs.promises.rename;
  let attempts = 0;
  t.mock.method(fs.promises, 'rename', async (from: string, to: string) => {
    if (to === file && ++attempts === 1) {
      fs.writeFileSync(file, repaired);
      throw Object.assign(new Error('Busy'), { code: 'EBUSY' });
    }
    return rename(from, to);
  });
  await assert.rejects(recoverVhaFileFromBackup(file, review), /changed/);
  assert.equal(attempts, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), repaired);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), backup);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['busy.scaena', 'busy.scaena.bak']);
});

test('reports the preserved copy when recovery stops after staging', async (t) => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'changed.scaena');
  const updated = JSON.stringify(createCatalogue('Updated'));
  fs.writeFileSync(file, '{');
  fs.writeFileSync(file + '.bak', JSON.stringify(createCatalogue('Backup')));
  const review = await readVhaFileWithBackup(file);
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (...args: Parameters<typeof open>) => {
    if (String(args[0]).startsWith(file + '.tmp-')) { fs.writeFileSync(file + '.bak', updated); }
    return open(...args);
  });
  await assert.rejects(recoverVhaFileFromBackup(file, review), (error: unknown) => {
    assert.ok(error instanceof CatalogueRecoveryChangedError);
    assert.ok(error.corruptPath);
    assert.equal(fs.readFileSync(error.corruptPath, 'utf8'), '{');
    return true;
  });
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), updated);
  assert.equal(fs.readdirSync(directory).length, 3);
});

test('never replaces a missing primary created at the moment of publication', async (t) => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'race.scaena');
  const repaired = JSON.stringify(createCatalogue('Repaired'));
  const backup = JSON.stringify(createCatalogue('Backup'));
  fs.writeFileSync(file + '.bak', backup);
  const review = await readVhaFileWithBackup(file);
  const link = fs.promises.link;
  t.mock.method(fs.promises, 'link', async (from: string, to: string) => {
    fs.writeFileSync(file, repaired, { flag: 'wx' });
    return link(from, to);
  });
  await assert.rejects(recoverVhaFileFromBackup(file, review), CatalogueRecoveryChangedError);
  assert.equal(fs.readFileSync(file, 'utf8'), repaired);
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), backup);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['race.scaena', 'race.scaena.bak']);
});

test('allows recovery of a missing primary only once from the same review', async () => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, 'absent.scaena');
  const backup = JSON.stringify(createCatalogue('Backup'));
  fs.writeFileSync(file + '.bak', backup);
  const review = await readVhaFileWithBackup(file);
  const first = recoverVhaFileFromBackup(file, review);
  const second = recoverVhaFileFromBackup(file, review);
  assert.equal((await first).corruptPath, undefined);
  await assert.rejects(second, /changed/);
  assert.equal(fs.readFileSync(file, 'utf8'), backup);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['absent.scaena', 'absent.scaena.bak']);
});

test('continues the write queue after an invalid write is rejected', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'failed-queue.scaena');
  fs.writeFileSync(cataloguePath, JSON.stringify(createCatalogue('Original')));

  const invalidWrite = writeVhaJsonAtomically(cataloguePath, '{');
  const validWrite = writeVhaJsonAtomically(cataloguePath, JSON.stringify(createCatalogue('Valid')));

  await assert.rejects(invalidWrite);
  await validWrite;
  assert.equal(parseVhaJson(fs.readFileSync(cataloguePath)).hubName, 'Valid');
});

test('does not overwrite an existing invalid catalogue or its valid backup', async () => {
  const directory = createTemporaryDirectory();
  const cataloguePath = path.join(directory, 'externally-damaged.scaena');
  const invalidPrimary = '{"hubName":"Externally damaged"';
  const validBackup = JSON.stringify(createCatalogue('Backup'));
  fs.writeFileSync(cataloguePath, invalidPrimary);
  fs.writeFileSync(cataloguePath + '.bak', validBackup);

  await assert.rejects(
    writeVhaJsonAtomically(cataloguePath, JSON.stringify(createCatalogue('Replacement'))),
  );

  assert.equal(fs.readFileSync(cataloguePath, 'utf8'), invalidPrimary);
  assert.equal(fs.readFileSync(cataloguePath + '.bak', 'utf8'), validBackup);
});
