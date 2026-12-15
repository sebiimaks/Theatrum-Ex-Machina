import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { test } from 'node:test';
import { findDeletedMetadataOrigin } from '../interfaces/date-added';
import type { ImageElement, ImageLocation } from '../interfaces/final-object.interface';
import { IMPORT_ERROR_TAG, NewImageElement } from '../interfaces/final-object.interface';
import { copyRecoveredEntryMetadata, replaceRecoveredFolderEntry } from '../interfaces/folder-rescan';
import { ImportLocationIndex } from '../interfaces/import-location-index';
import { attachImageLocation, renameImageLocationFile } from '../interfaces/media-locations';

function video(fileName: string, fields: Partial<ImageElement> = {}): ImageElement {
  return { ...NewImageElement(), hash: fileName, fileName, partialPath: '/', ...fields };
}

function physical(location: ImageLocation): string {
  const roots = ['catalogue', 'catalogue/child', 'separate'];
  return path.posix.join(roots[location.inputSource], location.partialPath, location.fileName);
}

test('overlaps group parent and child aliases once and keep copies at other paths distinct', () => {
  const parent = video('same.mp4', { partialPath: '/child' });
  const child = video('same.mp4', { inputSource: 1 });
  const copy = video('same.mp4', { inputSource: 2 });
  const catalogue = [parent, copy];
  const index = new ImportLocationIndex(physical).forCatalogue(catalogue);
  const sharedPath = physical(child);
  assert.deepEqual(index.overlaps(sharedPath), [0]);
  assert.deepEqual(index.overlaps(physical(copy)), [1]);
  assert.equal(index.recoveryIndex(copy), -1);
  assert.equal(attachImageLocation(parent, child), true);
  index.update(0);
  assert.deepEqual(index.overlaps(sharedPath), [0]);
  catalogue.push(child);
  index.update(2);
  index.update(0);
  assert.deepEqual(index.overlaps(sharedPath), [0, 2]);
  child.deleted = true;
  index.update(2);
  assert.deepEqual(index.overlaps(sharedPath), [0]);
  renameImageLocationFile(parent, 'same.mp4', 'renamed.mp4');
  index.update(0);
  assert.deepEqual(index.overlaps(sharedPath), []);
  assert.deepEqual(index.overlaps('catalogue/child/renamed.mp4'), [0]);
});

test('unavailable roots and invalid locations cannot shadow other entries or a valid alias', () => {
  const alias = video('shared.mp4', { inputSource: 99 });
  const active = video('shared.mp4', { inputSource: 2 });
  attachImageLocation(alias, active);
  const invalid = video('../invalid.mp4');
  const index = new ImportLocationIndex(physical).forCatalogue([invalid, alias, video('other.mp4')]);
  assert.deepEqual(index.overlaps(physical(active)), [1]);
  assert.deepEqual(index.overlaps('catalogue/other.mp4'), [2]);
  assert.deepEqual(index.overlaps('invalid.mp4'), []);
});

test('failed imports follow exact legacy paths, catalogue order and live tags after replacements', () => {
  const incoming = video('entry.mp4');
  const first = video('entry.mp4', { deleted: true, inputSource: '0' as unknown as number });
  const second = video('entry.mp4', { metadataImportFailed: true });
  const catalogue = [first, second];
  const index = new ImportLocationIndex(physical).forCatalogue(catalogue);
  assert.equal(index.failedIndex(incoming), 1);
  first.tags = [IMPORT_ERROR_TAG];
  assert.equal(index.failedIndex(incoming), 0);
  index.update(0);
  assert.equal(index.failedIndex(incoming), 0);
  assert.equal(index.failedIndex({ ...incoming, partialPath: '' }), -1);
  assert.equal(index.failedIndex({ ...incoming, inputSource: 1 }), -1);
  first.tags = [];
  assert.equal(index.failedIndex(incoming), 1);
  catalogue[1] = video('replaced.mp4');
  index.update(1);
  assert.equal(index.failedIndex(incoming), -1);
  assert.deepEqual(index.overlaps(physical(incoming)), []);
});

test('recovery agrees with the linear resolver for duplicate hashes, moves, missing paths and mutable tags', () => {
  const incoming = video('incoming.mp4', { hash: 'shared', birthtime: 5, mtime: 12, fileSize: 123 });
  const deleted = { ...incoming, deleted: true, fileName: 'old.mp4' };
  const others: ImageElement[] = [
    { ...deleted, inputSource: 1 },
    { ...deleted, birthtime: 9 },
    { ...incoming, missing: true, hash: 'old' },
    { ...incoming, missing: true, inputSource: 1 },
    { ...incoming, missing: true, fileName: 'moved.mp4' },
    { ...deleted, hash: 'fallback', metadataImportFailed: true },
    { ...deleted, hash: 'another-fallback', tags: [IMPORT_ERROR_TAG], inputSource: 2 },
    { ...incoming, hash: '', missing: true },
    { ...incoming },
    { ...deleted, mtime: Number.NaN },
  ];
  const index = new ImportLocationIndex(physical);
  for (const first of [deleted, ...others]) {
    for (const second of others) {
      const catalogue = [video('other.mp4'), first, second];
      index.forCatalogue(catalogue);
      for (const hash of ['shared', 'new', '']) {
        const next = { ...incoming, hash };
        const origin = findDeletedMetadataOrigin(next, catalogue);
        assert.equal(index.recoveryIndex(next), origin ? catalogue.indexOf(origin) : -1);
      }
    }
  }
  index.forCatalogue([deleted]);
  const moved = { ...incoming, hash: 'new' };
  assert.equal(index.recoveryIndex(moved), -1);
  deleted.tags = [IMPORT_ERROR_TAG];
  assert.equal(index.recoveryIndex(moved), 0);
  deleted.tags = [];
  assert.equal(index.recoveryIndex(moved), -1);
});

test('a moved entry recovers once at its real position and refuses a stale replacement', () => {
  const previous = video('old.mp4', { deleted: true, notes: 'saved', dateAdded: 123, index: 99 });
  const catalogue = [video('other.mp4'), previous];
  const index = new ImportLocationIndex(physical).forCatalogue(catalogue);
  const moved = video('new.mp4', { hash: previous.hash });
  const position = index.recoveryIndex(moved);
  assert.equal(position, 1);
  assert.equal(replaceRecoveredFolderEntry(catalogue, moved, previous, 0), undefined);
  copyRecoveredEntryMetadata(moved, previous);
  assert.equal(replaceRecoveredFolderEntry(catalogue, moved, previous, position), 1);
  index.update(position);
  assert.equal(moved.notes, 'saved');
  assert.equal(moved.dateAdded, 123);
  assert.equal(moved.index, 1);
  assert.equal(index.recoveryIndex(moved), -1);
  assert.deepEqual(index.overlaps(physical(moved)), [1]);
});

test('catalogue switches, length changes and source remaps cannot reuse stale paths', () => {
  let root = 'initial';
  const index = new ImportLocationIndex(location => root + '/' + location.fileName);
  index.forCatalogue([video('old.mp4')]);
  const current = [video('new.mp4')];
  index.forCatalogue(current);
  assert.deepEqual(index.overlaps('initial/old.mp4'), []);
  assert.deepEqual(index.overlaps('initial/new.mp4'), [0]);
  current.unshift(video('first.mp4'));
  index.forCatalogue(current);
  assert.deepEqual(index.overlaps('initial/new.mp4'), [1]);
  root = 'changed';
  index.invalidate();
  assert.deepEqual(index.overlaps('initial/new.mp4'), []);
  index.forCatalogue(current);
  assert.deepEqual(index.overlaps('changed/new.mp4'), [1]);
});

test('a large import touches only incoming rows after one build, including gallery refreshes', () => {
  let accesses = 0;
  let resolutions = 0;
  const monitor = (entries: ImageElement[]) => new Proxy(entries, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) { accesses++; }
      return Reflect.get(target, key, receiver);
    },
  });
  const size = 10_000;
  const original = Array.from({ length: size }, (_, i) => video(i + '.mp4'));
  const catalogue = monitor(original);
  const index = new ImportLocationIndex(location => {
    resolutions++;
    return physical(location);
  }).forCatalogue(catalogue);
  assert.equal(resolutions, size);
  const next = monitor(original.slice());
  index.adoptCopy(catalogue, next);
  accesses = 0;
  const count = 250;
  for (let i = size; i < size + count; i++) {
    const incoming = video(i + '.mp4');
    index.forCatalogue(next);
    assert.deepEqual(index.overlaps(physical(incoming)), []);
    assert.equal(index.failedIndex(incoming), -1);
    assert.equal(index.recoveryIndex(incoming), -1);
    next.push(incoming);
    index.update(i);
    assert.deepEqual(index.overlaps(physical(incoming)), [i]);
  }
  assert.equal(resolutions, size + count);
  assert.ok(accesses <= count * 3, 'lookups cannot revisit the whole catalogue per incoming item');
});

test('rename recovery by hash skips unrelated rows with the same file stats', () => {
  let reads = 0;
  const catalogue = Array.from({ length: 1000 }, (_, i) => ({
    ...video(i + '.mp4'),
    get deleted() { reads++; return true; },
  }));
  const index = new ImportLocationIndex(physical).forCatalogue(catalogue);
  reads = 0;
  const incoming = video('moved.mp4', { hash: '300.mp4' });
  assert.equal(index.recoveryIndex(incoming), 300);
  assert.ok(reads <= 3, 'only the matching entry requires recovery checks');
});
