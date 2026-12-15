import '@angular/compiler';
import { ElementRef, Injector, runInInjectionContext } from '@angular/core';
import type { VirtualScrollerComponent } from '@iharbeck/ngx-virtual-scroller';
import { strict as assert } from 'node:assert';
import { test, type TestContext } from 'node:test';

import { NewImageElement } from '../interfaces/final-object.interface';
import type { ImageElement } from '../interfaces/final-object.interface';
import { FilmstripComponent } from '../src/app/components/views/filmstrip/filmstrip.component';
import { GalleryKeyboardDirective } from '../src/app/components/views/gallery-keyboard.directive';

function mockAnimationFrame(t: TestContext) {
  const before = globalThis.requestAnimationFrame;
  const pending: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = callback => pending.push(callback);
  t.after(() => {
    if (before) { globalThis.requestAnimationFrame = before; }
    else { Reflect.deleteProperty(globalThis, 'requestAnimationFrame'); }
  });
  return () => pending.splice(0).forEach(callback => callback(0));
}

function gallery() {
  const items = Array.from({ length: 11 }, (_, index) => ({
    ...NewImageElement(), index, cleanName: 'Video ' + index, screens: 5,
  }));
  const body = {};
  const doc = { activeElement: body, body };
  const buttons = items.map((item, i) => ({
    isConnected: true,
    getBoundingClientRect: () => ({ top: Math.floor(i / 3) * 100 }),
    focus() { doc.activeElement = this; },
    scrollIntoView() { /* no browser layout in Node */ },
  }));
  let finishScroll: () => void;
  const scroller = {
    items,
    viewPortItems: items.slice(0, 6),
    viewPortInfo: { startIndexWithBuffer: 0 },
    scrollToIndex(first: number, _align: boolean, _offset: number, _delay: number, done: () => void) {
      finishScroll = () => {
        for (const item of this.viewPortItems) {
          const button = buttons[item.index];
          button.isConnected = false;
          if (doc.activeElement === button) { doc.activeElement = doc.body; }
        }
        this.viewPortInfo.startIndexWithBuffer = first;
        this.viewPortItems = this.items.slice(first, first + 6);
        for (const item of this.viewPortItems) { buttons[item.index].isConnected = true; }
        done();
      };
    },
  };
  const host = {
    isConnected: true,
    focus() { doc.activeElement = this; },
    ownerDocument: doc,
    querySelectorAll: () => scroller.viewPortItems.map(item => buttons[item.index]),
  };
  const directive = runInInjectionContext(Injector.create({ providers: [] }), () => (
    new GalleryKeyboardDirective(scroller as unknown as VirtualScrollerComponent, new ElementRef(host as unknown as HTMLElement))
  ));
  const { HomeComponent } = require('../src/app/components/home.component');
  const played: [number, number | undefined][] = [];
  const folders: string[] = [];
  const home = Object.assign(Object.create(HomeComponent.prototype), {
    settingsButtons: {
      autoOpenDetails: { toggled: true }, showDetailsTray: { toggled: false }, showTags: { toggled: false },
    },
    catalogueOpenCoordinator: { isOpening: () => false },
    modalService: { dialog: { openDialogs: [] } },
    wizard: { showWizard: false },
    galleryKeyboard: () => directive,
    updateCurrentClickedItem() {},
    toggleButton(key: string) {
      this.settingsButtons[key].toggled = !this.settingsButtons[key].toggled;
    },
    handleFolderIconClicked(path: string) { folders.push(path); },
    openVideo(item: ImageElement, frame?: number) { played.push([item.index, frame]); },
  });
  Object.assign(directive, { batchTagging: () => home.batchTaggingMode });
  directive.galleryAction.subscribe(action => home.onGalleryAction(action));
  function key(name: string, index: number, props: Partial<KeyboardEvent> = {}, frame?: number) {
    let prevented = false;
    directive.keydown({
      key: name, currentTarget: buttons[index], preventDefault() { prevented = true; }, ...props,
    } as KeyboardEvent, items[index], frame);
    return prevented;
  }
  buttons[0].focus();
  return { directive, home, items, played, folders, key, scroller, buttons, doc, finish: () => finishScroll() };
}

test('Space selects and deselects without playing, Enter and assistive activation play once', () => {
  const { key, home, items, played, directive } = gallery();
  assert.ok(key(' ', 0));
  assert.equal(home.selectedVideo, items[0]);
  assert.equal(home.keyboardSelection, true);
  assert.equal(home.settingsButtons.showDetailsTray.toggled, true);
  assert.ok(key(' ', 0, { repeat: true }));
  assert.equal(home.selectedVideo, items[0]);
  key(' ', 0);
  assert.equal(home.selectedVideo, undefined);
  assert.equal(home.keyboardSelection, false);
  assert.equal(home.settingsButtons.showDetailsTray.toggled, false);
  assert.deepEqual(played, []);
  assert.ok(key('Enter', 1, {}, 0));
  key('Enter', 1, { repeat: true });
  assert.equal(home.selectedVideo, items[1]);
  directive.activate(items[2], 20, false);
  assert.deepEqual(played, [[1, 0], [2, undefined]]);
});

test('batch tagging never starts playback and folders stay navigable', t => {
  mockAnimationFrame(t);
  const { home, items, key, played, folders } = gallery();
  home.batchTaggingMode = true;
  key('Enter', 0);
  assert.equal(items[0].selected, true);
  key(' ', 0);
  assert.equal(items[0].selected, false);
  assert.equal(home.settingsButtons.showDetailsTray.toggled, false);
  Object.assign(items[1], { cleanName: '*FOLDER*', partialPath: '/Nature' });
  key(' ', 1);
  key('Enter', 1);
  assert.deepEqual(folders, ['/Nature', '/Nature']);
  assert.deepEqual(played, []);
});

test('shortcuts, text composition, open dialogs and obsolete cards cannot activate a preview', () => {
  const { home, key, played, scroller, items } = gallery();
  for (const props of [{ ctrlKey: true }, { shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }]) {
    assert.ok(key('Enter', 0, props));
  }
  assert.equal(key(' ', 0, { ctrlKey: true }), false);
  assert.equal(key('Tab', 0), false);
  key('Enter', 0, { defaultPrevented: true });
  home.settingsButtons.showTags.toggled = true;
  key('Enter', 0);
  home.settingsButtons.showTags.toggled = false;
  home.modalService.dialog.openDialogs.push({});
  key('Enter', 0);
  home.modalService.dialog.openDialogs.pop();
  scroller.items = items.slice(1);
  key('Enter', 0);
  assert.deepEqual(played, []);
  assert.equal(home.selectedVideo, undefined);
});

test('random playback ignores folder navigation entries, including the parent link', t => {
  const { home, items, played } = gallery();
  const original = globalThis.Element;
  class Preview {
    matches(selector: string) { return selector === 'button.gallery-preview'; }
    closest() { return null; }
  }
  Object.assign(globalThis, { Element: Preview });
  t.after(() => {
    if (original) { globalThis.Element = original; }
    else { Reflect.deleteProperty(globalThis, 'Element'); }
  });
  const shortcut = { key: ' ', ctrlKey: true, target: new Preview(), preventDefault() {} };
  const folders = [
    { ...items[0], cleanName: '*FOLDER*', fileName: '*UP*' },
    { ...items[1], cleanName: '*FOLDER*', index: -1 },
  ];
  home.pipeSideEffectService = { galleryShowing: folders };
  home.settingsButtons.spacePlaysRandom = { toggled: true };
  home.handleKeyboardEvent(shortcut);
  assert.equal(played.length, 0);
  home.pipeSideEffectService.galleryShowing = [...folders, items[2]];
  home.handleKeyboardEvent(shortcut);
  home.handleKeyboardEvent({ ...shortcut, repeat: true });
  assert.equal(played.length, 1);
  assert.equal(played[0][0], 2);
});

test('filmstrip playback follows a scrubbed frame and leaves an untouched strip at the start', () => {
  const { items, key, played } = gallery();
  const strip = runInInjectionContext(Injector.create({ providers: [] }), () => (
    new FilmstripComponent(undefined, undefined)
  ));
  Object.assign(strip, {
    video: () => items[0], hoverScrub: () => true, imgHeight: () => 90,
    filmstripHolder: () => ({ nativeElement: { getBoundingClientRect: () => ({ left: 0, width: 400 }) } }),
  });
  key('Enter', 0, {}, strip.scrubbedFrame);
  strip.updateFilmXoffset({ clientX: 399 } as PointerEvent);
  key('Enter', 0, {}, strip.scrubbedFrame);
  assert.deepEqual(played, [[0, undefined], [0, 4]]);
});

test('Recently played follows the activated item unless focus has moved elsewhere', t => {
  const paint = mockAnimationFrame(t);
  for (const tabAway of [false, true]) {
    const { key, buttons, doc, finish, home, items, scroller } = gallery();
    home.showRecentlyPlayedOnly = true;
    buttons[4].focus();
    key('Enter', 4);
    scroller.items = [...items.filter(item => item !== items[4]), items[4]];
    const otherControl = {};
    if (tabAway) { doc.activeElement = otherControl; }
    paint();
    if (!tabAway) { finish(); paint(); }
    assert.equal(doc.activeElement, tabAway ? otherControl : buttons[4]);
    assert.equal(scroller.viewPortInfo.startIndexWithBuffer, tabAway ? 0 : 10);
  }
});

test('arrow keys follow measured rows, including a partial row beyond the rendered slice', t => {
  const paint = mockAnimationFrame(t);
  const { key, buttons, doc, finish } = gallery();
  key('ArrowRight', 0);
  assert.equal(doc.activeElement, buttons[1]);
  key('ArrowDown', 1);
  assert.equal(doc.activeElement, buttons[4]);
  key('ArrowDown', 4);
  finish();
  paint();
  assert.equal(doc.activeElement, buttons[7]);
  key('ArrowRight', 7);
  key('ArrowDown', 8);
  assert.equal(doc.activeElement, buttons[10]);
  key('ArrowUp', 10);
  assert.equal(doc.activeElement, buttons[7]);
  key('Home', 7);
  finish();
  paint();
  assert.equal(doc.activeElement, buttons[0]);
});

test('late scroll completion does not take focus back from another control or a different result set', t => {
  const paint = mockAnimationFrame(t);
  for (const changed of ['none', 'focus', 'results']) {
    const { key, buttons, doc, finish, scroller } = gallery();
    key('End', 0);
    const other = {};
    if (changed === 'focus') { doc.activeElement = other; }
    if (changed === 'results') { scroller.items = [...scroller.items]; }
    finish();
    paint();
    assert.equal(doc.activeElement, changed === 'none' ? buttons[10] : changed === 'focus' ? other : doc.body);
  }
});
