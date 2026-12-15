import '@angular/compiler';
import { NEVER } from 'rxjs';
import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';
import { test } from 'node:test';

import type { CatalogueSaveResult } from '../interfaces/catalogue-session';
import { NewImageElement, type FinalObject } from '../interfaces/final-object.interface';
import { CatalogueEditorComponent } from '../src/app/components/catalogue-editor/catalogue-editor.component';
import { SourceFolderService } from '../src/app/components/statistics/source-folder.service';
import { AutoTagsSaveService } from '../src/app/components/tags-auto/tags-save.service';
import { ManualTagsService } from '../src/app/components/tags-manual/manual-tags.service';
import { ElectronService } from '../src/app/providers/electron.service';
import { CatalogueOpenCoordinatorService } from '../src/app/services/catalogue-open-coordinator.service';
import { CataloguePersistenceIpcService } from '../src/app/services/catalogue-persistence-ipc.service';
import { CatalogueSessionDocumentService } from '../src/app/services/catalogue-session-document.service';
import { ImageElementService } from '../src/app/services/image-element.service';
import type {
  ImageElement,
  InputSources,
  ScreenshotSettings,
} from '../interfaces/final-object.interface';
import {
  buildCatalogueDocument,
  catalogueDocumentForSave,
  collectCatalogueDocumentSource,
} from '../src/app/common/catalogue-session-document';
import type { CatalogueDocumentSaveSource } from '../src/app/common/catalogue-session-document';

function createSource(
  overrides: Partial<CatalogueDocumentSaveSource> = {},
): CatalogueDocumentSaveSource {
  return {
    accessMode: 'read-write',
    addTags: ['camera'],
    autoTagsDirty: false,
    hubName: 'Photography',
    images: [{ hash: 'video-hash' } as ImageElement],
    imagesDirty: false,
    inputDirs: { 0: { path: '/media', watch: true } } as InputSources,
    numOfFolders: 12,
    removeTags: ['hidden'],
    screenshotSettings: {
      clipHeight: 144,
      clipSnippetLength: 1,
      clipSnippets: 2,
      fixed: true,
      height: 288,
      n: 10,
    } as ScreenshotSettings,
    tagColors: { camera: '#123456' },
    tagDefinitions: ['camera', 'camera > rangefinder'],
    ...overrides,
  };
}

test('builds the complete version-3 catalogue document without cloning live state', () => {
  const source = createSource();
  const document = buildCatalogueDocument(source);

  assert.deepEqual(document, {
    addTags: ['camera'],
    hubName: 'Photography',
    images: [{ hash: 'video-hash' }],
    inputDirs: { 0: { path: '/media', watch: true } },
    numOfFolders: 12,
    removeTags: ['hidden'],
    screenshotSettings: source.screenshotSettings,
    tagColors: { camera: '#123456' },
    tagDefinitions: ['camera', 'camera > rangefinder'],
    version: 3,
  });
  assert.equal(document.images, source.images);
  assert.equal(document.inputDirs, source.inputDirs);
  assert.equal(document.addTags, source.addTags);
  assert.equal(document.removeTags, source.removeTags);
  assert.equal(document.screenshotSettings, source.screenshotSettings);
  assert.equal(document.tagColors, source.tagColors);
  assert.equal(document.tagDefinitions, source.tagDefinitions);
});

test('writable image or auto-tag changes independently make a document eligible to save', () => {
  const imageDocument = catalogueDocumentForSave(createSource({ imagesDirty: true }));
  const autoTagDocument = catalogueDocumentForSave(createSource({ autoTagsDirty: true }));

  assert.equal(imageDocument?.hubName, 'Photography');
  assert.equal(autoTagDocument?.hubName, 'Photography');
});

test('clean and read-only catalogues never produce a save document', () => {
  assert.equal(catalogueDocumentForSave(createSource()), null);
  assert.equal(catalogueDocumentForSave(createSource({
    accessMode: 'read-only',
    autoTagsDirty: true,
    imagesDirty: true,
  })), null);
});

test('the unconditional builder remains available for compatibility export', () => {
  const cleanReadOnlySource = createSource({ accessMode: 'read-only' });

  assert.equal(catalogueDocumentForSave(cleanReadOnlySource), null);
  assert.equal(buildCatalogueDocument(cleanReadOnlySource).hubName, 'Photography');
});

test('collects live persistence values and dirty flags through typed state ports', () => {
  const source = createSource({ autoTagsDirty: true, imagesDirty: true });
  const collected = collectCatalogueDocumentSource({
    accessMode: source.accessMode,
    hubName: source.hubName,
    numOfFolders: source.numOfFolders,
    screenshotSettings: source.screenshotSettings,
  }, {
    autoTags: {
      getAddTags: () => source.addTags,
      getRemoveTags: () => source.removeTags,
      needToSave: () => source.autoTagsDirty,
    },
    images: {
      finalArrayNeedsSaving: source.imagesDirty,
      imageElements: source.images,
    },
    manualTags: {
      getTagColors: () => source.tagColors,
      getTagDefinitions: () => source.tagDefinitions,
    },
    sourceFolders: {
      selectedSourceFolder: source.inputDirs,
    },
  });

  assert.equal(collected.images, source.images);
  assert.equal(collected.inputDirs, source.inputDirs);
  assert.equal(collected.addTags, source.addTags);
  assert.equal(collected.removeTags, source.removeTags);
  assert.equal(collected.tagColors, source.tagColors);
  assert.equal(collected.tagDefinitions, source.tagDefinitions);
  assert.equal(collected.screenshotSettings, source.screenshotSettings);
  assert.equal(collected.autoTagsDirty, true);
  assert.equal(collected.imagesDirty, true);
});

test('Home delegates save/open/close projection while export uses the unconditional builder', () => {
  const component = readFileSync(
    join(__dirname, '../src/app/components/home.component.ts'),
    'utf8',
  );
  const saveProjectionStart = component.indexOf('public getFinalObjectForSaving(): FinalObject | null');
  const exportStart = component.indexOf('public async exportVha2Catalogue(): Promise<void>');
  const saveProjection = component.slice(saveProjectionStart, exportStart);
  const exportMethod = component.slice(exportStart, component.indexOf('/**', exportStart + 10));

  assert.match(saveProjection, /this\.catalogueSessionDocument\.documentForSave/);
  assert.match(exportMethod, /this\.catalogueSessionDocument\.buildDocument/);
  assert.equal(exportMethod.includes('getFinalObjectForSaving'), false);
  assert.match(component, /getCurrentCatalogueForSave: \(\) => this\.getFinalObjectForSaving\(\)/);
  assert.match(
    component,
    /cataloguePersistenceIpc\.requestClose\(\s*this\.getSettingsForSave\(\),\s*this\.getFinalObjectForSaving\(\)/,
  );
});

/** Exercise the real renderer callbacks. Only the window, unrelated UI and IPC are stubbed. */
function renderer() {
  const electron = new ElectronService();
  const callbacks = new Map<string, (...args: unknown[]) => void>();
  const saves: {
    document: FinalObject;
    revision: number;
    finish: (result: CatalogueSaveResult) => void;
    reject: (error: Error) => void;
  }[] = [];
  const closes: { document: FinalObject | null; revision: number }[] = [];
  const opens: { document: FinalObject | null; revision: number }[] = [];
  electron.ipcRenderer = {
    on: (channel, callback) => {
      callbacks.set(channel, callback);
      return () => callbacks.delete(channel);
    },
    invoke: (channel, document, revision) => {
      assert.equal(channel, 'save-current-vha-file');
      return new Promise<CatalogueSaveResult>((finish, reject) => {
        saves.push({ document: structuredClone(document), revision, finish, reject });
      });
    },
    send: (channel, _settings, document, revision, openRevision) => {
      if (channel === 'close-window') {
        closes.push({ document: structuredClone(document), revision });
      } else if (channel === 'load-this-vha-file') {
        opens.push({ document: structuredClone(document), revision: openRevision });
      }
    },
  };
  const autoTags = new AutoTagsSaveService();
  const images = new ImageElementService();
  const manualTags = new ManualTagsService();
  const sources = new SourceFolderService();
  const editor = new CatalogueEditorComponent(electron, images, manualTags, undefined);
  const noop = () => undefined;
  // Load the same Angular component used by the app. Its type-only imports
  // reach a browser worker using import.meta, outside the CommonJS test target.
  const { HomeComponent } = require('../src/app/components/home.component');
  const home = Object.assign(Object.create(HomeComponent.prototype), {
    appState: {},
    autoTagsSaveService: autoTags,
    catalogueEditor: () => editor,
    catalogueOpenCoordinator: new CatalogueOpenCoordinatorService(electron),
    cataloguePersistenceIpc: new CataloguePersistenceIpcService(electron),
    catalogueSessionDocument: new CatalogueSessionDocumentService(autoTags, images, manualTags, sources),
    catalogueSessionGeneration: 0,
    cd: { detectChanges: noop },
    electronService: electron,
    imageElementService: images,
    manualTagsService: manualTags,
    pipeSideEffectService: { searchResults: NEVER, regexError: NEVER },
    resolutionFilterService: { finalResolutionMapBehaviorSubject: NEVER },
    sortOrderRef: () => ({ sortFilterElement: noop }),
    sourceFolderService: sources,
    starFilterService: { finalStarMapBehaviorSubject: NEVER },
    thumbnailRegenerationIpc: { connect: noop },
    translate: { setDefaultLang: noop },
    wizard: {},
    wordFrequencyService: { computeFrequencyArray: noop, finalMapBehaviorSubject: NEVER },
    blockActionDuringFolderThumbnailRegeneration: () => false,
    cancelIndividualThumbnailRegenerationForCatalogueLoad: noop,
    changeLanguage: noop, clearVideoSelection: noop, debounceImport: noop,
    fixManualTagTrayBreakingBug: noop, getSettingsForSave: () => ({}), justStarted: noop,
    savePreviousViewSize: noop, scheduleGalleryLayoutRefresh: noop, updateVhaFileHistory: noop,
    setUpDurationFilterValues: noop, setUpSizeFilterValues: noop,
    setUpTimesPlayedFilterValues: noop, setUpYearFilterValues: noop,
  });
  home.ngOnInit();
  function emit(channel: string, ...args: unknown[]): void {
    assert.ok(callbacks.has(channel));
    callbacks.get(channel)(undefined, ...args);
  }
  const entry = (name: string) => ({
    ...NewImageElement(), cleanName: name, fileName: name + '.mp4', hash: name, screens: 10,
  });
  function load(revision: number, accessMode = 'read-write'): void {
    const document = buildCatalogueDocument(createSource({ images: [entry('first')] }));
    emit('final-object-returning', document, 'same.scaena', 'output', false, accessMode, revision);
    editor.images = images.imageElements;
  }
  load(1);
  return { autoTags, closes, editor, emit, entry, home, images, load, opens, saves };
}

test('hash copy feedback waits for confirmation and ignores older results', async () => {
  const electron = new ElectronService();
  const editor = new CatalogueEditorComponent(electron, undefined, undefined, undefined);
  const first = { ...NewImageElement(), hash: 'one' };
  const second = { ...NewImageElement(), hash: 'two', index: 1 };
  let confirm: (ok: boolean) => void;
  electron.copyText = text => {
    assert.equal(text, first.hash);
    return new Promise<boolean>(resolve => { confirm = resolve; });
  };
  const pending = editor.copyHash(first);
  assert.equal(editor.hashCopyButtonText(first), 'Copy');
  confirm(true);
  await pending;
  assert.equal(editor.hashCopyButtonText(first), 'Copied');

  const older = editor.copyHash(first);
  electron.copyText = async () => false;
  await editor.copyHash(second);
  confirm(true);
  await older;
  assert.equal(editor.hashCopyButtonText(first), 'Copy');
  assert.equal(editor.hashCopyButtonText(second), 'Copy failed');
});

test('a delayed save keeps a new scan for one deferred close', async () => {
  const { autoTags, closes, emit, entry, home, images, saves } = renderer();
  images.finalArrayNeedsSaving = true;
  autoTags.addAddTag('first tag');
  const pending = home.saveCurrentVhaFile();
  await home.saveCurrentVhaFile();
  emit('please-shut-down-ASAP');
  home.initiateClose();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].revision, 1);
  assert.equal(closes.length, 0);

  emit('new-video-meta', entry('second'), '/media', 2);
  assert.equal(saves[0].document.images.length, 1);
  assert.equal(images.imageElements.length, 2);
  saves[0].finish({ status: 'saved' });
  await pending;
  assert.equal(home.catalogueEditorSaveStatus, 'Unsaved Changes');
  assert.equal(images.finalArrayNeedsSaving, true);
  assert.equal(autoTags.needToSave(), false);
  assert.equal(closes.length, 1);
  assert.equal(closes[0].revision, 2);
  assert.deepEqual(closes[0].document.images.map(item => item.hash), ['first', 'second']);
  emit('close-window-save-failed', 'Disk full');
  assert.equal(home.isClosing, false);
  assert.ok(home.getFinalObjectForSaving());
});

test('only the acknowledged revision of each store becomes clean', async () => {
  const { autoTags, home, images, saves } = renderer();
  images.finalArrayNeedsSaving = true;
  autoTags.addAddTag('initial');
  const pending = home.saveCurrentVhaFile();
  autoTags.addRemoveTag('initial');
  saves[0].finish({ status: 'saved' });
  await pending;
  assert.equal(images.finalArrayNeedsSaving, false);
  assert.equal(autoTags.needToSave(), true);
  assert.ok(home.getFinalObjectForSaving().removeTags.includes('initial'));

  const second = home.saveCurrentVhaFile();
  images.imageElements[0].notes = 'later edit';
  images.finalArrayNeedsSaving = true;
  saves[1].finish({ status: 'saved' });
  await second;
  assert.equal(home.catalogueEditorSaveStatus, 'Unsaved Changes');
  const third = home.saveCurrentVhaFile();
  assert.equal(saves[2].document.images[0].notes, 'later edit');
  saves[2].finish({ status: 'saved' });
  await third;
  assert.equal(home.catalogueEditorSaveStatus, 'Saved');
  assert.equal(home.getFinalObjectForSaving(), null);
  autoTags.addAddTag('after completion');
  assert.equal(home.catalogueEditorSaveStatus, 'Unsaved Changes');
});

test('failed and rejected saves cancel deferred close and retain all edits for retry', async () => {
  const { autoTags, closes, home, images, saves } = renderer();
  images.finalArrayNeedsSaving = true;
  autoTags.addAddTag('edit');
  const first = home.saveCurrentVhaFile();
  home.initiateClose();
  saves[0].finish({ status: 'error', error: 'Exceeds 256 MiB' });
  await first;
  assert.match(home.catalogueEditorSaveStatus, /Save failed.*256 MiB/);
  assert.equal(images.finalArrayNeedsSaving, true);
  assert.equal(autoTags.needToSave(), true);
  const second = home.saveCurrentVhaFile();
  saves[1].reject(new Error('Disconnected'));
  await second;
  assert.match(home.catalogueEditorSaveStatus, /Save failed.*Disconnected/);
  assert.equal(home.catalogueEditorSaving, false);
  const retry = home.saveCurrentVhaFile();
  saves[2].finish({ status: 'saved' });
  await retry;
  assert.equal(closes.length, 0);
  assert.equal(home.getFinalObjectForSaving(), null);
});

test('a late reply cannot change a new save or close a reloaded hub with the same path', async () => {
  const { closes, home, images, load, saves } = renderer();
  images.finalArrayNeedsSaving = true;
  const old = home.saveCurrentVhaFile();
  home.initiateClose();
  load(2);
  images.finalArrayNeedsSaving = true;
  const current = home.saveCurrentVhaFile();
  assert.equal(saves[1].revision, 2);
  saves[0].finish({ status: 'saved' });
  await old;
  assert.equal(home.catalogueEditorSaving, true);
  assert.equal(images.finalArrayNeedsSaving, true);
  assert.equal(home.catalogueEditorSaveStatus, '');
  saves[1].finish({ status: 'saved' });
  await current;
  assert.equal(closes.length, 0);
  assert.equal(home.getFinalObjectForSaving(), null);
  load(3, 'read-only');
  images.finalArrayNeedsSaving = true;
  home.initiateClose();
  assert.equal(closes[0].document, null);
});

test('native close and hub changes validate focused tag drafts before taking a snapshot', () => {
  const { closes, editor, emit, home, images, opens } = renderer();
  home.catalogueEditorOpen = true;
  editor.updateTagDraft(images.imageElements[0], 'Parent > > Child');
  emit('please-shut-down-ASAP');
  emit('open-catalogue-from-system', 'other.scaena');
  assert.equal(closes.length, 0);
  assert.equal(opens.length, 0);
  assert.equal(editor.metadataTransferError, true);
  editor.updateTagDraft(images.imageElements[0], 'Parent > Child');
  emit('open-catalogue-from-system', 'other.scaena');
  assert.deepEqual(opens[0].document.images[0].tags, ['Parent > Child']);
  assert.equal(home.catalogueOpenCoordinator.isOpening(), true);
  emit('please-shut-down-ASAP');
  assert.equal(closes.length, 0);
  emit('current-vha-file-save-failed', 'Disk full');
  assert.equal(home.catalogueOpenCoordinator.isOpening(), false);
  editor.updateTagDraft(images.imageElements[0], 'Corrected');
  emit('please-shut-down-ASAP');
  assert.deepEqual(closes[0].document.images[0].tags, ['Corrected']);
});

test('an external open waits for a manual save and receives the latest snapshot', async () => {
  const { emit, entry, home, images, opens, saves } = renderer();
  images.finalArrayNeedsSaving = true;
  const pending = home.saveCurrentVhaFile();
  emit('open-catalogue-from-system', 'other.scaena');
  assert.equal(opens.length, 0);
  emit('new-video-meta', entry('new'), '/media', 2);
  saves[0].finish({ status: 'saved' });
  await pending;
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(opens.length, 1);
  assert.equal(opens[0].revision, 2);
  assert.deepEqual(opens[0].document.images.map(item => item.hash), ['first', 'new']);
});
