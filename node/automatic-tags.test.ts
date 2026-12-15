import '@angular/compiler';
import { ChangeDetectorRef, Injector, runInInjectionContext } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { createRequire } from 'node:module';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as ts from 'typescript';

import { NewImageElement } from '../interfaces/final-object.interface';
import { AutoTagsService } from '../src/app/components/tags-auto/autotags.service';
import { TagMatchPipe } from '../src/app/components/tags-auto/tag-match.pipe';
import { AutoTagsSaveService } from '../src/app/components/tags-auto/tags-save.service';
import { ImageElementService } from '../src/app/services/image-element.service';

const workerSource = ts.transpileModule(
  readFileSync(join(__dirname, '../src/app/components/tags-auto/tags.worker.ts'), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

/** Run the real worker calculation, but control when the result reaches the renderer. */
class ControlledWorker {
  onmessage: (message: { data: unknown }) => void;
  onerror: () => void;
  onmessageerror: () => void;
  terminated = 0;
  reply: () => void;

  postMessage(data: unknown): void {
    const callback = this.onmessage;
    runInNewContext(workerSource, {
      addEventListener: (_name: string, listener: (message: { data: unknown }) => void) => {
        listener({ data: structuredClone(data) });
      },
      postMessage: (result: unknown) => {
        this.reply = () => callback({ data: structuredClone(result) });
      },
    });
  }

  terminate(): void { this.terminated++; }
}

const entries = (name: string, count = 5) => Array.from({ length: count }, (_, i) => ({
  ...NewImageElement(), cleanName: name + ' ' + i, fileName: name + ' ' + i + '.mp4',
}));

function setup() {
  const images = new ImageElementService();
  const saved = new AutoTagsSaveService();
  const tags = new AutoTagsService(saved, images);
  const workers: ControlledWorker[] = [];
  const generate = () => tags.generateAllTags(() => {
    const worker = new ControlledWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const load = (name: string, add: string[] = [], remove: string[] = []) => {
    images.finalArrayNeedsSaving = false;
    saved.restoreSavedTags(add, remove);
    images.imageElements = entries(name);
  };
  const words = () => [...tags.getOneWordTags(), ...tags.getTwoWordTags()].map(row => [row.word, row.freq]);
  load('Orchard');
  return { images, saved, tags, workers, generate, load, words };
}

test('rapid reopen waits for one calculation and notes-only changes reuse results', async () => {
  const h = setup();
  const first = h.generate();
  assert.equal(h.generate(), first);
  assert.deepEqual(h.words(), []);
  assert.equal(h.tags.isReady(), false);
  h.images.finalArrayNeedsSaving = true;
  assert.equal(h.generate(), first);
  h.workers[0].reply();
  assert.equal(await first, 'ready');
  assert.equal(h.workers[0].terminated, 1);
  h.images.updateNumberOfTimesPlayed(0);
  assert.equal(h.generate(), first);
  assert.equal(h.workers.length, 1);
  assert.deepEqual(h.words(), [['orchard', 5]]);
});

test('hub reloads clear cached names and overrides even for identical labels, paths or filenames', async () => {
  const h = setup();
  const first = h.generate();
  h.workers[0].reply();
  await first;
  h.load('Harbour');
  assert.deepEqual(h.words(), []);
  assert.equal(h.tags.findMatches('orchard'), 0);
  const second = h.generate();
  h.workers[1].reply();
  await second;
  assert.deepEqual(h.words(), [['harbour', 5]]);
  h.load('Harbour', ['special'], ['harbour']);
  const third = h.generate();
  h.workers[2].reply();
  await third;
  assert.deepEqual(h.words(), [['special', 0]]);
  assert.equal(h.saved.needToSave(), false);
});

test('hub switches cancel work even when the dialog is closed and ignore late replies', async () => {
  const h = setup();
  const first = h.generate();
  h.load('Blue_Harbour');
  assert.equal(await first, 'stale');
  assert.equal(h.workers[0].terminated, 1);
  const second = h.generate();
  h.workers[0].reply();
  assert.deepEqual(h.words(), []);
  h.workers[1].reply();
  assert.equal(await second, 'ready');
  h.workers[0].reply();
  assert.deepEqual(h.words(), [['blue harbour', 5]]);
  assert.equal(h.tags.findMatches('ORCHARD'), 0);
});

test('live import, deletion, rename and recovery invalidate changed names while dirty', async () => {
  const h = setup();
  const first = h.generate();
  h.images.imageElements.push(...entries('Glacier'));
  h.images.finalArrayNeedsSaving = true;
  const scan = h.generate();
  assert.equal(await first, 'stale');
  h.workers[1].reply();
  await scan;
  assert.deepEqual(h.words(), [['glacier', 5], ['orchard', 5]]);
  h.images.imageElements[0].deleted = true;
  h.images.imageElements[6].missing = true;
  h.images.finalArrayNeedsSaving = true;
  const deleted = h.generate();
  h.workers[2].reply();
  await deleted;
  assert.deepEqual(h.words(), [['glacier', 5]]);
  h.images.replaceFileNameInFinalArray('Orchard 5.mp4', 'Glacier 0.mp4', 5);
  const renamed = h.generate();
  h.workers[3].reply();
  await renamed;
  assert.deepEqual(h.words(), [['orchard', 5]]);
  delete h.images.imageElements[0].deleted;
  h.images.finalArrayNeedsSaving = true;
  const recovered = h.generate();
  h.workers[4].reply();
  await recovered;
  assert.deepEqual(h.words(), [['orchard', 6]]);
});

test('reject an outdated reply even before Angular requests the replacement', async () => {
  const h = setup();
  const pending = h.generate();
  h.images.imageElements[0].cleanName = 'Other';
  h.images.finalArrayNeedsSaving = true;
  h.workers[0].reply();
  assert.equal(await pending, 'stale');
  assert.equal(h.tags.isReady(), false);
  assert.deepEqual(h.words(), []);
  assert.equal(h.tags.canWeAdd('hidden'), false);
  assert.equal(h.workers[0].terminated, 1);
});

test('preserve current unsaved additions and exclusions across recalculation and reopen', async () => {
  const h = setup();
  const first = h.generate();
  h.saved.addAddTag('orchard 2');
  h.saved.addRemoveTag('orchard');
  h.workers[0].reply();
  await first;
  assert.deepEqual(h.words(), [['orchard 2', 1]]);
  assert.equal(h.tags.canWeAdd('custom'), true);
  h.saved.addAddTag('custom');
  h.tags.removeTag('orchard 2');
  h.saved.addRemoveTag('orchard 2');
  assert.equal(h.generate(), first);
  assert.deepEqual(h.words(), [['custom', 0]]);
  h.images.imageElements.push(...entries('Custom', 1));
  h.images.finalArrayNeedsSaving = true;
  const scan = h.generate();
  h.workers[1].reply();
  await scan;
  assert.deepEqual(h.words(), [['custom', 1]]);
  assert.equal(h.saved.needToSave(), true);
  assert.deepEqual(h.saved.getAddTags(), ['custom']);
  assert.deepEqual(h.saved.getRemoveTags(), ['orchard', 'orchard 2']);
});

test('worker startup, send, execution and message failures release resources and allow retry', async () => {
  const h = setup();
  assert.equal(await h.tags.generateAllTags(() => { throw new Error(); }), 'failed');
  const refusing = new ControlledWorker();
  refusing.postMessage = () => { throw new Error(); };
  assert.equal(await h.tags.generateAllTags(() => refusing as unknown as Worker), 'failed');
  assert.equal(refusing.terminated, 1);
  for (const kind of ['onerror', 'onmessageerror', 'invalid', 'malformed'] as const) {
    const pending = h.generate();
    const worker = h.workers.at(-1);
    if (kind === 'invalid') { worker.onmessage({ data: null }); }
    else if (kind === 'malformed') { worker.onmessage({ data: new Map([[123, 5]]) }); }
    else { worker[kind](); }
    assert.equal(await pending, 'failed');
    assert.equal(worker.terminated, 1);
    assert.equal(worker.onmessage, null);
    worker.reply();
    assert.deepEqual(h.words(), []);
  }
  const retry = h.generate();
  h.workers.at(-1).reply();
  assert.equal(await retry, 'ready');
  assert.deepEqual(h.words(), [['orchard', 5]]);
});

function dialogHarness() {
  const h = setup();
  let checks = 0;
  let focused = 0;
  const injector = Injector.create({ providers: [
    { provide: AutoTagsService, useValue: h.tags },
    { provide: AutoTagsSaveService, useValue: h.saved },
    { provide: ChangeDetectorRef, useValue: { markForCheck: () => checks++ } },
    { provide: TranslateService, useValue: { instant: () => 'found' } },
  ] });
  // The renderer references a browser worker URL. Supply the module location and
  // worker constructor to run its real Angular lifecycle in this CommonJS target.
  const file = join(__dirname, '../src/app/components/tags-auto/tags.component.ts');
  const source = readFileSync(file, 'utf8').replace('import.meta.url', '"file:///synthetic/"');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true,
  } });
  const Dialog = runInNewContext(outputText + '\nexports.TagsComponent;', {
    require: createRequire(file), exports: {}, URL, clearTimeout, setTimeout,
    Worker: class extends ControlledWorker {
      constructor() { super(); h.workers.push(this); }
    },
  });
  const open = () => {
    const dialog = runInInjectionContext(injector, () => new Dialog());
    dialog.filterInput = () => ({ nativeElement: { focus: () => focused++ } });
    dialog.ngOnChanges();
    return dialog;
  };
  return { h, injector, open, checks: () => checks, focused: () => focused };
}

test('read-only hubs allow tag searches without adding or excluding suggestions', async () => {
  const { h, injector, open } = dialogHarness();
  const dialog = open();
  dialog.catalogueReadOnly = () => true;
  h.workers[0].reply();
  await Promise.resolve();
  const searches: string[] = [];
  dialog.tagClicked.subscribe((word: string) => searches.push(word));
  dialog.currentAdding = 'extra';
  dialog.addThisTag();
  assert.equal(dialog.showingStatusMessage, false);
  dialog.startEditMode();
  assert.equal(dialog.editMode, false);
  dialog.tagWasClicked('orchard');
  assert.deepEqual(searches, ['orchard']);
  assert.deepEqual(h.words(), [['orchard', 5]]);
  assert.equal(h.saved.needToSave(), false);
  dialog.ngOnDestroy();
  injector.destroy();
});

test('dialog closes safely, shares rapid reopen work and coalesces live scans while keeping drafts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { h, injector, open, checks, focused } = dialogHarness();
  const closed = open();
  closed.ngOnDestroy();
  const dialog = open();
  assert.equal(h.workers.length, 1);
  h.workers[0].reply();
  await Promise.resolve();
  assert.equal(checks(), 1);
  t.mock.timers.tick(350);
  assert.equal(focused(), 1);
  const pipe = runInInjectionContext(injector, () => new TagMatchPipe());
  dialog.currentAdding = 'orchard';
  assert.equal(pipe.transform(dialog.currentAdding, h.images.changes.currentRevision), '5 found');
  for (let i = 0; i < 10; i++) {
    h.images.imageElements.push(...entries('Orchard', 1));
    h.images.finalArrayNeedsSaving = true;
    dialog.ngOnChanges();
  }
  t.mock.timers.tick(200);
  assert.equal(h.workers.length, 2);
  h.workers[1].reply();
  await Promise.resolve();
  assert.equal(dialog.currentAdding, 'orchard');
  assert.equal(pipe.transform(dialog.currentAdding, h.images.changes.currentRevision), '15 found');
  h.load('Harbour');
  dialog.ngOnChanges();
  assert.equal(dialog.currentAdding, '');
  h.workers[2].onerror();
  await Promise.resolve();
  assert.equal(dialog.loading, false);
  assert.equal(dialog.failed, true);
  dialog.refresh();
  h.workers[3].reply();
  await Promise.resolve();
  assert.equal(dialog.oneWordTags[0].word, 'harbour');
  dialog.ngOnDestroy();
  t.mock.timers.tick(500);
  assert.equal(focused(), 1);
  injector.destroy();
});
