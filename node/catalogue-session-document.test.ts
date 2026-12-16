import '@angular/compiler';
import { NEVER, Subject, Subscription } from 'rxjs';
import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test } from 'node:test';

import { insertTemporaryFields } from './main-support';
import type { CatalogueSaveResult } from '../interfaces/catalogue-session';
import type { RendererToMainArgs, RendererToMainInvokeArgs } from '../interfaces/electron-bridge';
import { IMPORT_ERROR_TAG, NewImageElement, type FinalObject } from '../interfaces/final-object.interface';
import { FolderThumbnailRegenerationSession } from '../src/app/common/folder-thumbnail-regeneration-session';
import { CatalogueSaveState } from '../src/app/common/catalogue-save-state';
import { CatalogueEditorComponent } from '../src/app/components/catalogue-editor/catalogue-editor.component';
import { ShortcutsService } from '../src/app/components/shortcuts/shortcuts.service';
import { SourceFolderService } from '../src/app/components/statistics/source-folder.service';
import { AutoTagsSaveService } from '../src/app/components/tags-auto/tags-save.service';
import { ManualTagsService } from '../src/app/components/tags-manual/manual-tags.service';
import { FileSearchPipe } from '../src/app/pipes/file-search.pipe';
import { FolderViewPipe } from '../src/app/pipes/folder-view.pipe';
import { WordFrequencyPipe } from '../src/app/pipes/word-frequency.pipe';
import { WordFrequencyService } from '../src/app/pipes/word-frequency.service';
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
  // Replace just the persistence transport used in this fixture. Keep the
  // document and revision positions tied to the real channel contracts.
  Object.assign(electron.ipcRenderer, {
    on: (channel: string, callback: (...args: unknown[]) => void) => {
      callbacks.set(channel, callback);
      return () => callbacks.delete(channel);
    },
    invoke: (channel: string, ...[document, revision]: RendererToMainInvokeArgs['save-current-vha-file']) => {
      assert.equal(channel, 'save-current-vha-file');
      return new Promise<CatalogueSaveResult>((finish, reject) => {
        saves.push({ document: structuredClone(document), revision, finish, reject });
      });
    },
    send: (...request:
      | ['close-window', ...RendererToMainArgs['close-window']]
      | ['load-this-vha-file', ...RendererToMainArgs['load-this-vha-file']]
    ) => {
      if (request[0] === 'close-window') {
        closes.push({ document: structuredClone(request[2]), revision: request[3] });
      } else if (request[0] === 'load-this-vha-file') {
        opens.push({ document: structuredClone(request[2]), revision: request[4] });
      }
    },
  });
  const autoTags = new AutoTagsSaveService();
  const images = new ImageElementService();
  const manualTags = new ManualTagsService();
  const sources = new SourceFolderService();
  const editor = new CatalogueEditorComponent(electron, images, manualTags, undefined, undefined);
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
    catalogueSave: new CatalogueSaveState(),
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
    subscriptions: new Subscription(),
    folderThumbnailRegenerationSession: new FolderThumbnailRegenerationSession(),
    thumbnailRegenerationTimer: null,
    thumbnailRegenerationIpc: { connect: noop, disconnect: noop },
    translate: { setDefaultLang: noop },
    renameFileResponseBehaviorSubject: { next: noop },
    zone: { run: (work: () => void) => work() },
    wizard: {},
    wordFrequencyService: new WordFrequencyService(autoTags),
    blockActionDuringFolderThumbnailRegeneration: () => false,
    cancelIndividualThumbnailRegenerationForCatalogueLoad: noop,
    changeLanguage: noop, clearVideoSelection: noop, debounceImport: noop,
    fixManualTagTrayBreakingBug: noop, getSettingsForSave: () => ({}), justStarted: noop,
    savePreviousViewSize: noop, scheduleGalleryLayoutRefresh: noop, updateVhaFileHistory: noop,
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
  return { autoTags, callbacks, closes, editor, emit, entry, home, images, load, manualTags, opens, saves, sources };
}

test('opening a tagged catalogue counts assignments once and retains the first spelling of each path', () => {
  const { emit, entry, manualTags, images } = renderer();
  const videos = [
    { ...entry('one'), duration: 60, tags: ['ART > Ink', 'art>ink', 'Trees', 'trees', ''] },
    { ...entry('two'), duration: 60, tags: ['Art > ink', 'Art>Ink', 'TREES', 'Café'] },
  ];
  const originalTags = videos.map(video => video.tags.slice());
  const catalogue = buildCatalogueDocument(createSource({
    images: videos,
    tagDefinitions: ['Unused', 'Art > Ink', 'ART > INK', 'unused'],
  }));
  let changes = 0;
  manualTags.tagDefinitionsPersistenceChangedSubject.subscribe(() => changes++);
  let refreshes = 0;
  const refresh = manualTags.forceTagSortPipeUpdate.bind(manualTags);
  manualTags.forceTagSortPipeUpdate = () => { refreshes++; refresh(); };
  emit('final-object-returning', catalogue, 'tagged.scaena', 'output', false, 'read-write', 2);

  assert.deepEqual(manualTags.tagsList, ['Unused', 'Art > Ink', 'art>ink', 'Trees', 'Café']);
  assert.deepEqual([...manualTags.tagsFrequencyMap], [['Art > Ink', 2], ['art>ink', 2], ['Trees', 3], ['Café', 1]]);
  assert.deepEqual(videos.map(video => video.tags), originalTags);
  assert.equal(changes, 0);
  assert.equal(images.finalArrayNeedsSaving, false);
  assert.ok(refreshes <= 2, 'only refresh the tag list for definitions and the completed batch');

  manualTags.rebuildFromImages([{ ...videos[0], deleted: true }, videos[1]]);
  assert.deepEqual([...manualTags.tagsFrequencyMap], [['Art > Ink', 1], ['art>ink', 1], ['Trees', 1], ['Café', 1]]);
  assert.equal(manualTags.getTagDefinitions()[0], 'Unused');
  assert.equal(changes, 0);
});

test('an edit keeps the selected copy of identical entries and deletion clears it', () => {
  const { home, images, entry } = renderer();
  const [first, second] = insertTemporaryFields([entry('same'), entry('same')]);
  home.selectedVideo = second;
  images.imageElements = [{ ...first }, { ...second, notes: 'edited' }];
  home.handleCatalogueEntriesChanged();
  assert.equal(home.selectedVideo, images.imageElements[1]);

  images.imageElements[1].deleted = true;
  home.handleCatalogueEntriesChanged();
  assert.equal(home.selectedVideo, undefined);
});

test('large catalogue filters handle more entries than the function argument limit', () => {
  const { home, entry } = renderer();
  const item = { ...entry('common'), fileSize: 8, duration: 40, timesPlayed: 2, year: 2022 };
  const entries = Array<ImageElement>(200_000).fill(item);
  entries[0] = { ...item, duration: 1200, fileSize: 500, year: 1990 };
  entries[1] = { ...item, year: -1 };
  entries[entries.length - 1] = { ...item, year: 2024, timesPlayed: 20 };
  home.setUpDurationFilterValues(entries);
  home.setUpSizeFilterValues(entries);
  home.setUpYearFilterValues(entries);
  home.setUpTimesPlayedFilterValues(entries);
  assert.equal(home.durationOutlierCutoff, 40);
  assert.equal(home.sizeOutlierCutoff, 500);
  assert.equal(home.yearMinCutoff, 1989);
  assert.equal(home.yearCutoff, 2024);
  assert.equal(home.timesPlayedCutoff, 20);
});

test('filter bounds remain finite for empty catalogues and small collections without years', () => {
  const { home, entry } = renderer();
  home.setUpDurationFilterValues([]);
  home.setUpSizeFilterValues([]);
  home.setUpTimesPlayedFilterValues([]);
  home.setUpYearFilterValues([]);
  assert.equal(home.durationOutlierCutoff, 0);
  assert.equal(home.sizeOutlierCutoff, 0);
  assert.equal(home.timesPlayedCutoff, 0);
  assert.equal(home.yearMinCutoff, 0);
  assert.equal(home.yearCutoff, 0);

  for (const durations of [[9], [22, 4], [10, 12, 4]]) {
    const rows = durations.map(duration => ({ ...entry('clip'), duration, year: -1 }));
    home.setUpDurationFilterValues(rows);
    home.setUpYearFilterValues(rows);
    assert.equal(home.durationOutlierCutoff, Math.max(...durations));
    assert.equal(home.yearMinCutoff, 0);
    assert.equal(home.yearCutoff, 0);
  }
});

test('a large folder displays every direct child in its original order', () => {
  const { entry } = renderer();
  const files = Array<ImageElement>(200_000).fill(entry('middle'));
  files[0] = entry('first');
  files[files.length - 1] = entry('last');
  const visible = new FolderViewPipe().transform(files, true, '');
  assert.equal(visible.length, files.length);
  assert.ok(visible.every((item, index) => item === files[index]));
});

test('an explicit launch skips saved catalogue restoration and the wizard while retaining settings', () => {
  const { emit, home, opens } = renderer();
  const settings = { appState: { currentZoomLevel: 1, currentVhaFile: 'previous.scaena' } };
  let restored = 0;
  let wizard = 0;
  home.restoreSettingsFromBefore = () => { restored++; };
  home.showOpeningWizard = () => { wizard++; };
  home.syncAppIconTheme = () => undefined;
  home.settingsButtons = { darkMode: {} };
  emit('settings-returning', settings, 'en', true, 4);
  assert.equal(restored, 1);
  assert.equal(opens.length, 0);
  assert.equal(wizard, 0);
  emit('open-catalogue-from-system', 'selected.scaena');
  assert.equal(opens.length, 1);
  assert.equal(opens[0].revision, 4);
  emit('catalogue-open-request-finished');
  settings.appState.currentVhaFile = '';
  emit('settings-returning', settings, 'en', true, 5);
  assert.equal(wizard, 0);
  emit('settings-returning', settings, 'en', false, 5);
  assert.equal(wizard, 1);
  settings.appState.currentVhaFile = 'previous.scaena';
  emit('settings-returning', settings, 'en', false, 6);
  assert.equal(opens.length, 2);
  assert.equal(opens[1].revision, 6);
});

test('automatic tag searches use the same words as suggestions and keep typed filters literal', () => {
  const { home, entry } = renderer();
  home.filters = { 4: { array: [], bool: true } };
  home.settingsButtons = { fileIntersection: { toggled: false } };
  home.toggleButton = home.showSidebar = home.scrollToTop = () => undefined;
  const search = new FileSearchPipe();
  const filter = home.filters[4];
  const clips = [entry('Blue_Harbour_1'), entry('blue-harbour-2'), entry('Blue ocean harbour')];
  const matches = () => search.transform(clips, filter.array, filter.bool, false, 'file', false,
    false, false, false, undefined, undefined, filter.autoTagTerms);
  home.autoTagClicked('blue harbour');
  assert.deepEqual(matches(), clips.slice(0, 2));
  home.onEnterKey('_1', 4);
  assert.deepEqual(matches(), [clips[0]]);
  home.onBackspace('', 4);
  assert.deepEqual(matches(), clips.slice(0, 2));
  home.removeThisFilter(0, 4);
  home.onEnterKey('blue harbour', 4);
  assert.deepEqual(matches(), []);
});

test('renaming refreshes the filename search and Word cloud without replacing the video', () => {
  const { home, images, emit } = renderer();
  const original = images.imageElements[0];
  const search = new FileSearchPipe();
  const cloud = new WordFrequencyPipe(home.wordFrequencyService);
  let lastRows: ImageElement[];
  let matches: ImageElement[];
  // Model the gallery's pure pipes, which only rerun when their inputs change.
  home.cd.detectChanges = () => {
    if (lastRows === images.imageElements) { return; }
    lastRows = images.imageElements;
    matches = search.transform(lastRows, ['first'], false, true, 'file');
    cloud.transform(lastRows, true, false, true, false, '');
  };
  home.cd.detectChanges();
  assert.deepEqual(matches, [original]);
  emit('rename-file-response', 0, false, 'orchard.mp4', 'first.mp4');
  assert.equal(images.imageElements, lastRows);
  emit('rename-file-response', 0, true, 'orchard.mp4', 'first.mp4');
  assert.equal(images.imageElements[0], original);
  assert.deepEqual(matches, []);
  assert.equal(home.wordFrequencyService.finalMapBehaviorSubject.value[0].word, 'orchard');
});

test('Word cloud keeps repeated words and gives equally common words a finite size', () => {
  const service = new WordFrequencyService(new AutoTagsSaveService());
  service.addString('orchard orchard harbour harbour');
  service.computeFrequencyArray(2);
  const words = service.finalMapBehaviorSubject.value;
  assert.deepEqual(words.map(row => row.word), ['orchard', 'harbour']);
  assert.ok(words.every(row => row.freq === 2 && row.height >= 12 && row.height <= 22));
  service.addString('orchard orchard orchard coast coast harbour');
  service.computeFrequencyArray(2);
  assert.deepEqual(service.finalMapBehaviorSubject.value, [
    { word: 'orchard', freq: 3, height: 22 },
    { word: 'coast', freq: 2, height: 12 },
  ]);
});

test('Word cloud clears previous automatic tags on a new session and on empty or excluded results', () => {
  const { home, load, entry, autoTags } = renderer();
  const service: WordFrequencyService = home.wordFrequencyService;
  const pipe = new WordFrequencyPipe(service);
  const cloud = () => service.finalMapBehaviorSubject.value.map(word => word.word);
  const showOrchard = () => pipe.transform([entry('orchard')], true, false, true, false, '');
  showOrchard();
  assert.deepEqual(cloud(), ['orchard']);
  load(2);
  assert.deepEqual(cloud(), []);
  showOrchard();
  pipe.transform([], true, false, true, false, '');
  assert.deepEqual(cloud(), []);
  showOrchard();
  autoTags.addRemoveTag('orchard');
  showOrchard();
  assert.deepEqual(cloud(), []);
});

test('hash copy feedback waits for confirmation and ignores older results', async () => {
  const electron = new ElectronService();
  const editor = new CatalogueEditorComponent(electron, undefined, undefined, undefined, undefined);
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

test('destroying Home detaches desktop and filter listeners and invalidates a deferred close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const filtersStarted of [false, true]) {
    const { callbacks, closes, home, images, manualTags, saves } = renderer();
    const results = new Subject<number>();
    home.pipeSideEffectService.searchResults = results;
    if (filtersStarted) {
      t.mock.timers.tick(100);
    }
    assert.equal(results.observed, filtersStarted);
    assert.equal(manualTags.tagColorPersistenceChangedSubject.observed, true);
    assert.ok(callbacks.has('all-files-found-in-dir'));
    images.finalArrayNeedsSaving = true;
    const saving = home.saveCurrentVhaFile();
    home.initiateClose();
    home.ngOnDestroy();
    t.mock.timers.tick(100);
    assert.equal(callbacks.size, 0);
    assert.equal(results.observed, false);
    assert.equal(manualTags.tagColorPersistenceChangedSubject.observed, false);
    assert.equal(manualTags.tagDefinitionsPersistenceChangedSubject.observed, false);
    assert.equal(manualTags.showColorPickerSubject.observed, false);
    saves[0].finish({ status: 'saved' });
    await saving;
    assert.equal(closes.length, 0);
    assert.equal(images.finalArrayNeedsSaving, true);
  }
});

test('save completions acknowledge one write only and discard close requests on reset or read-only', () => {
  const state = new CatalogueSaveState();
  let acknowledgements = 0;
  const record = () => { acknowledgements++; };
  const old = state.begin(record);
  assert.throws(() => state.begin(record), /in progress/);
  assert.equal(state.deferClose(), true);
  state.reset();
  assert.equal(state.deferClose(), false);
  const readOnly = state.begin(record);
  assert.equal(old({ status: 'saved' }), 'stale');
  assert.equal(state.saving, true);
  assert.equal(state.deferClose(), true);
  assert.equal(readOnly({ status: 'read-only', error: 'Read only' }), 'stay');
  assert.equal(state.feedback(true), 'Read only');
  assert.equal(acknowledgements, 0);
  const retry = state.begin(record);
  assert.equal(retry({ status: 'saved' }), 'stay');
  assert.equal(retry({ status: 'error', error: 'late' }), 'stale');
  assert.equal(state.feedback(false), 'Saved');
  assert.equal(state.feedback(true), 'Unsaved Changes');
  assert.equal(acknowledgements, 1);
});

test('late scans leave a newer scan active and only a valid result changes the matching subtree', () => {
  const { emit, entry, home, images, sources } = renderer();
  const video = images.imageElements[0];
  Object.assign(video, { partialPath: '/Camera', notes: 'Keep', tags: ['Nature'] });
  const sibling = { ...entry('sibling'), partialPath: '/Camera2' };
  images.imageElements.push(sibling);
  images.finalArrayNeedsSaving = false;
  let refreshes = 0;
  home.resetFinalArrayRef = () => { refreshes++; };
  sources.replaceDiscoveredDirectoriesInScope(0, '', ['Camera/Old', 'Camera2']);
  emit('started-watching-this-dir', 0, 'Camera');
  for (const [root, scope] of [['/old', 'Camera'], ['/media', 'Camera2'], ['/media', '..']]) {
    emit('all-files-found-in-dir', 0, new Map(), root, scope, []);
    assert.equal(sources.getActiveScanScope(0), 'Camera');
    assert.equal(sources.areAllFinishedScanning(), false);
    assert.equal(images.finalArrayNeedsSaving, false);
    assert.deepEqual(sources.getDiscoveredDirectories(0), ['Camera/Old', 'Camera2']);
  }
  emit('all-files-found-in-dir', 0, new Map(), '/media', 'Camera', ['Camera/New']);
  assert.equal(sources.areAllFinishedScanning(), true);
  assert.deepEqual(sources.getDiscoveredDirectories(0), ['Camera', 'Camera/New', 'Camera2']);
  assert.equal(video.missing, true);
  assert.notEqual(sibling.missing, true);
  assert.equal(video.notes, 'Keep');
  assert.deepEqual(video.tags, ['Nature']);
  assert.equal(images.finalArrayNeedsSaving, true);
  assert.equal(refreshes, 1);
  images.finalArrayNeedsSaving = false;
  emit('started-watching-this-dir', 0, 'Camera');
  emit('all-files-found-in-dir', 0, new Map(), '/media', 'Camera', ['Camera/New']);
  assert.equal(images.finalArrayNeedsSaving, false);
  assert.equal(refreshes, 1);
  emit('started-watching-this-dir', 0, 'Camera');
  emit('all-files-found-in-dir', 0, new Map([['/media/Camera/first.mp4', 1]]), '/media', 'Camera', []);
  assert.notEqual(video.missing, true);
  assert.equal(images.finalArrayNeedsSaving, true);
  assert.equal(refreshes, 2);
});

test('a scan through an equivalent source root uses the spelling carried by the snapshot', t => {
  const { emit, images, sources } = renderer();
  // Simulate a Windows source match on case-sensitive test hosts.
  const scannedRoot = resolve('/MEDIA');
  t.mock.method(sources, 'matchesSourcePath', (index: number, root: string) =>
    index === 0 && root === scannedRoot);
  images.finalArrayNeedsSaving = false;
  emit('started-watching-this-dir', 0, '');
  emit('all-files-found-in-dir', 0, new Map([[join(scannedRoot, 'first.mp4'), 1]]), scannedRoot, '', ['Seen']);
  assert.equal(sources.areAllFinishedScanning(), true);
  assert.deepEqual(sources.getDiscoveredDirectories(0), ['Seen']);
  assert.notEqual(images.imageElements[0].missing, true);
  assert.equal(images.finalArrayNeedsSaving, false);
  assert.equal(sources.selectedSourceFolder[0].path, '/media');
});

test('malformed scan results leave catalogue entries and cached directories unchanged', () => {
  const { emit, images, sources } = renderer();
  sources.replaceDiscoveredDirectoriesInScope(0, '', ['Known']);
  images.finalArrayNeedsSaving = false;
  const before = structuredClone(images.imageElements);
  for (const [files, directories] of [
    [new Map(), ['../invalid']],
    [new Map([['/media/first.mp4', 0]]), []],
    [new Map([['/media/./first.mp4', 1]]), []],
    [new Map([['/media/first.mp4/', 1]]), []],
    [new Map([['/media/other/../first.mp4', 1]]), []],
    [new Map([['/media-other/first.mp4', 1]]), []],
    [new Map([[null, 1]]), []],
    [new Map([['relative.mp4', 1]]), []],
    [[], []],
  ]) {
    emit('started-watching-this-dir', 0, '');
    emit('all-files-found-in-dir', 0, files, '/media', '', directories);
    assert.equal(sources.areAllFinishedScanning(), true);
    assert.deepEqual(sources.getDiscoveredDirectories(0), ['Known']);
    assert.deepEqual(images.imageElements, before);
    assert.equal(images.finalArrayNeedsSaving, false);
  }
});

test('shortcut restoration keeps custom keys and supplies the legacy filter shortcut in both directions', () => {
  const shortcuts = new ShortcutsService();
  shortcuts.initializeFromSaved({ a: 'showThumbnails' });
  assert.equal(shortcuts.actionToKeyMap.get('showThumbnails'), 'a');
  assert.equal(shortcuts.keyToActionMap.get('0'), 'clearAllFilters');
  assert.equal(shortcuts.actionToKeyMap.get('clearAllFilters'), '0');
  shortcuts.initializeFromSaved(new Map([['c', 'clearAllFilters']]));
  assert.equal(shortcuts.keyToActionMap.has('0'), false);
  assert.equal(shortcuts.actionToKeyMap.get('clearAllFilters'), 'c');
  shortcuts.initializeFromSaved({ 0: 'darkMode' });
  assert.equal(shortcuts.keyToActionMap.get('0'), 'darkMode');
  assert.equal(shortcuts.actionToKeyMap.has('clearAllFilters'), false);
});

test('pressing an assigned shortcut again removes it and current settings preserve the removal', () => {
  const shortcuts = new ShortcutsService();
  shortcuts.setNewKeyBinding('d', 'darkMode');
  shortcuts.setNewKeyBinding('0', 'clearAllFilters');
  assert.equal(shortcuts.keyToActionMap.has('d'), false);
  assert.equal(shortcuts.actionToKeyMap.has('darkMode'), false);
  assert.equal(shortcuts.keyToActionMap.has('0'), false);
  assert.equal(shortcuts.actionToKeyMap.has('clearAllFilters'), false);

  const { emit, home } = renderer();
  home.restoreSettingsFromBefore = home.syncAppIconTheme = () => undefined;
  home.settingsButtons = { darkMode: {} };
  home.shortcutService = new ShortcutsService();
  emit('settings-returning', {
    appState: { currentZoomLevel: 1 },
    settingsSchemaVersion: 1,
    shortcuts: Object.fromEntries(shortcuts.keyToActionMap),
  }, 'en', true, 5);
  assert.deepEqual(home.shortcutService.keyToActionMap, shortcuts.keyToActionMap);
  assert.equal(home.shortcutService.actionToKeyMap.has('clearAllFilters'), false);
  home.shortcutService.setNewKeyBinding('x', 'darkMode');
  assert.equal(home.shortcutService.actionToKeyMap.has('makeLarger'), false);
  assert.equal(home.shortcutService.keyToActionMap.get('x'), 'darkMode');
  home.shortcutService.setNewKeyBinding('q', 'darkMode');
  assert.equal(home.shortcutService.keyToActionMap.get('q'), 'quit');
});

test('language restoration only selects supported dictionaries', () => {
  const { home } = renderer();
  const selected: string[] = [];
  home.changeLanguage = (language: string) => selected.push(language);
  home.setOrRestoreLanguage('ja', 'fr-CA');
  home.setOrRestoreLanguage('constructor', 'FR-CA');
  home.setOrRestoreLanguage(undefined, 'xx');
  home.setOrRestoreLanguage(undefined, undefined);
  assert.deepEqual(selected, ['ja', 'fr', 'en', 'en']);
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

test('metadata arrivals reuse the index across shallow gallery refreshes and reloads discard pending work', t => {
  const { emit, entry, home, images, load } = renderer();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  delete home.debounceImport; // Exercise the real batched gallery refresh.
  let reads = 0;
  const initial = Array.from({ length: 1000 }, (_, index) => ({ ...entry('base-' + index), index }));
  initial[0] = {
    ...initial[0],
    get deleted() { reads++; return false; },
    get metadataImportFailed() { reads++; return false; },
    get fileName() { reads++; return 'base-0.mp4'; },
  };
  images.imageElements = initial;
  emit('new-video-meta', entry('new-0'), '/media', 2);
  assert.ok(reads > 0);
  reads = 0;
  for (let i = 1; i <= 200; i++) {
    emit('new-video-meta', entry('new-' + i), '/media', i + 2);
  }
  assert.notEqual(images.imageElements, initial);
  assert.equal(images.imageElements.length, 1201);
  assert.equal(reads, 0, 'later imports must not revisit unrelated paths after a gallery refresh');

  load(203);
  const reloaded = images.imageElements;
  t.mock.timers.tick(3000);
  assert.equal(images.imageElements, reloaded, 'the old refresh must not run against the new hub');
  emit('new-video-meta', entry('base-0'), '/media', 204);
  assert.deepEqual(images.imageElements.map(item => item.hash), ['first', 'base-0']);
});

test('a watcher attaches aliases, marks the shared path missing and recovers moved metadata only once', () => {
  const { emit, entry, home, images, sources } = renderer();
  sources.selectedSourceFolder[1] = { path: '/media/sub', watch: true };
  const video = { ...entry('shared'), partialPath: '/sub', notes: 'original', dateAdded: 123 };
  emit('new-video-meta', video, '/media', 2);
  home.selectedVideo = video;
  emit('known-source-location-found', 1, resolve('/media/sub/shared.mp4'), '/media/sub');
  assert.deepEqual(images.imageElements[1].locations.map(location => location.inputSource), [0, 1]);
  emit('new-video-meta', { ...entry('shared'), inputSource: 1 }, '/media/sub', 3);
  assert.equal(images.imageElements.length, 2);
  assert.equal(images.imageElements[1].locations.length, 2, 'watcher echoes cannot duplicate an alias');

  emit('single-file-deleted', 1, 'shared.mp4');
  assert.ok(images.imageElements[1].locations.every(location => location.missing));
  assert.equal(images.imageElements[1].missing, true);
  // When a location goes missing the surviving alias can become preferred.
  const preferred = images.imageElements[1].inputSource;
  const moved = { ...entry('moved'), hash: 'shared', inputSource: preferred };
  emit('new-video-meta', moved, sources.selectedSourceFolder[preferred].path, 4);
  assert.equal(home.selectedVideo, moved);
  assert.equal(images.imageElements[1], moved);
  assert.equal(images.imageElements[1].index, 1);
  assert.equal(images.imageElements[1].notes, 'original');
  assert.equal(images.imageElements[1].dateAdded, 123);
  assert.equal(images.imageElements[1].missing, undefined);
  emit('new-video-meta', { ...entry('shared'), inputSource: 1 }, '/media/sub', 5);
  assert.equal(images.imageElements.length, 3, 'an identical copy at the old path is a separate video');
  assert.equal(images.imageElements[2].notes, undefined);
});

test('rename echoes are harmless while changed contents and reuse of the old name are imported', () => {
  const { emit, entry, images } = renderer();
  const original = images.imageElements[0];
  original.notes = 'keep';
  emit('new-video-meta', entry('first'), '/media', 2);
  emit('rename-file-response', 0, true, 'renamed.mp4', 'first.mp4');
  emit('new-video-meta', { ...entry('renamed'), hash: original.hash }, '/media', 3);
  assert.equal(images.imageElements[0], original);
  assert.equal(original.fileName, 'renamed.mp4');
  emit('new-video-meta', { ...entry('renamed'), hash: 'changed' }, '/media', 4);
  emit('new-video-meta', { ...entry('first'), hash: 'other' }, '/media', 5);
  assert.deepEqual(images.imageElements.map(item => [item.hash, item.notes]), [
    ['changed', 'keep'], ['other', undefined],
  ]);
});

test('relink rejects late metadata from the old root and refreshes the same entry at the new root', () => {
  const { emit, entry, images, sources } = renderer();
  emit('new-video-meta', entry('first'), '/media', 2);
  emit('old-folder-reconnected', 0, '/new-root', '/media', 'same.scaena');
  assert.equal(sources.selectedSourceFolder[0].path, '/new-root');
  emit('new-video-meta', entry('late'), '/media', 3);
  emit('new-video-meta', { ...entry('first'), hash: 'updated' }, '/new-root', 4);
  assert.deepEqual(images.imageElements.map(item => item.hash), ['updated']);
});

test('editor path edits, deletion and restoration change which rows can receive new metadata', () => {
  const { editor, emit, entry, home, images } = renderer();
  editor.entriesChanged.subscribe(() => home.handleCatalogueEntriesChanged());
  const original = images.imageElements[0];
  emit('new-video-meta', entry('first'), '/media', 2);
  editor.updateStringField(original, 'partialPath', 'other');
  emit('new-video-meta', entry('first'), '/media', 3);
  assert.equal(images.imageElements.length, 2);
  editor.deleteEntry(original);
  emit('new-video-meta', { ...entry('new'), partialPath: '/other', fileName: 'first.mp4' }, '/media', 4);
  assert.equal(images.imageElements.length, 3);
  assert.equal(original.deleted, true);
  editor.deleteEntry(images.imageElements[2]);
  editor.restoreEntry(original);
  emit('new-video-meta', { ...entry('first'), partialPath: '/other', hash: 'changed' }, '/media', 5);
  assert.equal(images.imageElements[0].hash, 'changed');
  assert.equal(images.imageElements.length, 3);
});

test('the editor receives replacement rows before the next edit, while appends stay batched', t => {
  const { editor, emit, entry, home, images } = renderer();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  delete home.debounceImport;
  home.catalogueEditorOpen = true;
  for (let i = 1; i < 20; i++) {
    images.imageElements.push({ ...entry('extra-' + i), index: i });
  }
  editor.refreshFilteredEntries();
  editor.entriesChanged.subscribe(() => home.handleCatalogueEntriesChanged());
  // Model the editor's [images] input, which only changes on a new array reference.
  home.cd.detectChanges = () => {
    if (editor.images !== images.imageElements) {
      editor.images = images.imageElements;
      editor.refreshFilteredEntries();
    }
  };

  const initial = images.imageElements;
  emit('new-video-meta', { ...entry('extra'), metadataImportFailed: true }, '/media', 2);
  assert.equal(images.imageElements, initial);
  emit('single-file-deleted', 0, 'first.mp4');
  emit('new-video-meta', { ...entry('moved'), hash: 'first' }, '/media', 3);
  editor.updateNotes(editor.filteredEntries[0], 'after move');
  assert.equal(images.imageElements[0].notes, 'after move');
  assert.equal(home.newVideoImportTimeout, null);

  emit('new-video-meta', { ...entry('moved'), hash: 'changed' }, '/media', 4);
  editor.updateNotes(editor.filteredEntries[0], 'after replacement');
  assert.equal(home.getFinalObjectForSaving().images[0].notes, 'after replacement');

  editor.deleteEntry(editor.filteredEntries[20]);
  emit('new-video-meta', entry('extra'), '/media', 5);
  assert.equal(editor.filteredEntries[20], images.imageElements[20], 'exact-path retry is editable immediately');

  home.catalogueEditorOpen = false;
  const previous = images.imageElements;
  emit('new-video-meta', { ...entry('moved'), hash: 'again' }, '/media', 6);
  assert.equal(images.imageElements, previous);
  t.mock.timers.tick(3000);
  assert.notEqual(images.imageElements, previous);
});

test('recovering a deleted failure counts only live tags and leaves unrelated failures intact', () => {
  const { editor, emit, entry, home, images, manualTags } = renderer();
  editor.entriesChanged.subscribe(() => home.handleCatalogueEntriesChanged());
  const failed = (name: string) => ({
    ...entry(name), metadataImportFailed: true, tags: [IMPORT_ERROR_TAG],
  });
  emit('new-video-meta', failed('unrelated'), '/media', 2);
  emit('new-video-meta', failed('old'), '/media', 3);
  editor.updateTagDraft(images.imageElements[2], IMPORT_ERROR_TAG + ', camera');

  editor.deleteEntry(images.imageElements[2]);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
  emit('new-video-meta', failed('moved'), '/media', 4);
  assert.equal(images.imageElements.length, 3);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 2);
  assert.equal(manualTags.tagsFrequencyMap.get('camera'), 1);

  editor.deleteEntry(images.imageElements[2]);
  emit('new-video-meta', entry('moved'), '/media', 5);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
  assert.equal(manualTags.tagsFrequencyMap.get('camera'), 1);
});

test('trash and source removal exclude deleted rows from tag counts until recovery', () => {
  const { emit, entry, home, images, manualTags, sources } = renderer();
  sources.selectedSourceFolder[1] = { path: '/second', watch: false };
  const failed = { ...entry('failed'), metadataImportFailed: true, tags: [IMPORT_ERROR_TAG] };
  emit('new-video-meta', { ...failed, inputSource: 1 }, '/second', 2);
  emit('new-video-meta', { ...failed }, '/media', 3);
  const trashed = images.imageElements[2];
  emit('file-deleted', trashed);
  emit('file-deleted', trashed);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
  emit('new-video-meta', { ...failed }, '/media', 4);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 2);
  home.deleteInputSourceFiles(1);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
  emit('new-video-meta', { ...entry('other'), hash: failed.hash }, '/media', 5);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
});

test('successful metadata retries remove just the recovered videos from the import error count', () => {
  const { emit, entry, images, manualTags } = renderer();
  for (const [i, name] of ['one', 'two'].entries()) {
    emit('new-video-meta', {
      ...entry(name), hash: 'failed-' + name, metadataImportFailed: true, tags: [IMPORT_ERROR_TAG],
    }, '/media', i + 2);
  }
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 2);
  const failed = images.imageElements[1];
  const originalDate = failed.dateAdded;
  failed.notes = 'keep these notes';
  failed.tags.push('camera');
  emit('new-video-meta', entry('one'), '/media', 4);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
  const recovered = images.imageElements[1];
  assert.equal(recovered.metadataImportFailed, undefined);
  assert.deepEqual(recovered.tags, ['camera']);
  assert.equal(recovered.notes, 'keep these notes');
  assert.equal(recovered.dateAdded, originalDate);
  emit('new-video-meta', { ...entry('one'), hash: 'replaced' }, '/media', 5);
  assert.equal(manualTags.tagsFrequencyMap.get(IMPORT_ERROR_TAG), 1);
  emit('new-video-meta', entry('two'), '/media', 6);
  assert.equal(manualTags.tagsFrequencyMap.has(IMPORT_ERROR_TAG), false);
  assert.equal(images.imageElements.length, 3);
});

test('steady arrivals cannot postpone the gallery update and completion flushes the last batch', t => {
  const { emit, entry, home, images } = renderer();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  delete home.debounceImport;
  home.filePathService = { refreshGeneratedPreviews: () => undefined };
  const initial = Array.from({ length: 100 }, (_, index) => ({ ...entry('base-' + index), index }));
  images.imageElements = initial;
  emit('new-video-meta', entry('first-batch'), '/media', 2);
  t.mock.timers.tick(2000);
  emit('new-video-meta', entry('same-batch'), '/media', 3);
  assert.equal(images.imageElements, initial);
  t.mock.timers.tick(1000);
  const refreshed = images.imageElements;
  assert.notEqual(refreshed, initial);
  emit('new-video-meta', entry('last-batch'), '/media', 4);
  emit('import-progress-update', 1, 1, 'done');
  assert.notEqual(images.imageElements, refreshed);
  assert.equal(images.imageElements.length, 103);
  assert.equal(home.newVideoImportTimeout, null);
});
