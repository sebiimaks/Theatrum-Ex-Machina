import '@angular/compiler';
import { Injector, runInInjectionContext } from '@angular/core';
import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { NewImageElement } from '../interfaces/final-object.interface';
import type { VideoClickEmit } from '../interfaces/shared-interfaces';
import { FilePathService } from '../src/app/components/views/file-path.service';
import { ThumbnailComponent } from '../src/app/components/views/thumbnail/thumbnail.component';
import { ImageElementService } from '../src/app/services/image-element.service';

function thumbnail(screens = 5, compact = false) {
  const settings = { cycle: true, scrub: true, reset: true };
  const images = new ImageElementService();
  const item = { ...NewImageElement(), hash: 'video', screens, duration: 60, index: 0 };
  images.imageElements = [item];
  const card = runInInjectionContext(Injector.create({ providers: [] }), () => (
    new ThumbnailComponent(new FilePathService(undefined), images)
  ));
  Object.assign(card, {
    compactView: () => compact,
    folderPath: () => 'sample',
    hubName: () => 'hub',
    thumbAutoAdvance: () => settings.cycle,
    hoverScrub: () => settings.scrub,
    returnToFirstScreenshot: () => settings.reset,
  });
  card.video = item;

  let lastClick: VideoClickEmit;
  card.videoClick.subscribe(event => { lastClick = event; });
  function frame(): number | undefined {
    card.clickVideo({} as PointerEvent);
    return lastClick.thumbIndex;
  }
  return { card, settings, images, item, frame };
}

for (const compact of [false, true]) {
  const layout = compact ? 'compact' : 'regular';

  test(layout + ' thumbnails wrap repeatedly and clicks always report the displayed frame', t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { card, frame } = thumbnail(5, compact);
    assert.equal(frame(), undefined);
    assert.equal(card.hover, false);
    card.mouseEntered();
    assert.equal(card.hover, true);
    for (let tick = 0; tick < 13; tick++) {
      assert.equal(card.percentOffset, (tick % 5) * 20);
      assert.equal(frame(), tick % 5);
      t.mock.timers.tick(750);
    }
    card.mouseLeft();
    t.mock.timers.tick(750);
    assert.equal(card.hover, false);
    assert.equal(frame(), undefined);
    card.mouseEntered();
    t.mock.timers.tick(750);
    assert.equal(frame(), 1);
    card.ngOnDestroy();
    t.mock.timers.tick(750);
    assert.equal(frame(), 1);
  });

  test(layout + ' one-frame previews stay fixed even with cycling and scrubbing enabled', t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { card, frame } = thumbnail(1, compact);
    card.mouseEntered();
    t.mock.timers.tick(7500);
    assert.equal(frame(), 0);
    assert.equal(card.percentOffset, 0);
    card.mouseLeft();
    assert.equal(frame(), undefined);
  });
}

test('scrubbing uses the card bounds, clamps both edges and cycles from the scrubbed frame', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { card, frame, settings } = thumbnail();
  card.mouseEntered();
  const move = (clientX: number, width = 200) => {
    const currentTarget = { getBoundingClientRect: () => ({ left: 80, width }) };
    card.mouseIsMoving({ currentTarget, clientX } as unknown as MouseEvent);
  };
  move(60);
  assert.equal(frame(), 0);
  move(180);
  assert.equal(frame(), 2);
  t.mock.timers.tick(750);
  assert.equal(frame(), 3);
  move(280);
  assert.equal(frame(), 4);
  move(300);
  assert.equal(card.percentOffset, 80);
  t.mock.timers.tick(750);
  assert.equal(frame(), 0);
  move(160, 100);
  assert.equal(frame(), 4);
  move(160, 0);
  assert.equal(frame(), 0);
  settings.cycle = false;
  card.mouseLeft();
  card.mouseEntered();
  move(180);
  t.mock.timers.tick(750);
  assert.equal(frame(), 2);
});

test('re-entry resumes a retained frame and never leaves multiple timers running', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { card, settings, frame } = thumbnail();
  settings.scrub = false;
  settings.reset = false;
  card.video.defaultScreen = 3;
  card.mouseEntered();
  card.mouseEntered();
  t.mock.timers.tick(750);
  assert.equal(frame(), 4);
  card.mouseLeft();
  t.mock.timers.tick(750);
  assert.equal(frame(), 4);
  card.mouseEntered();
  t.mock.timers.tick(750);
  assert.equal(frame(), 0);
  settings.cycle = false;
  t.mock.timers.tick(750);
  assert.equal(frame(), 0);
});

test('changing the row on a reused card discards its old timer, frame and cached URLs', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { card, frame } = thumbnail();
  const cover = card.firstFilePath();
  const strip = card.fullFilePath();
  card.mouseEntered();
  t.mock.timers.tick(750);
  card.video = { ...card.video, hash: 'replacement', defaultScreen: 3 };
  t.mock.timers.tick(750);
  assert.equal(frame(), 3);
  assert.equal(card.percentOffset, 60);
  assert.notEqual(card.firstFilePath(), cover);
  assert.notEqual(card.fullFilePath(), strip);
  card.video.defaultScreen = 0;
  assert.equal(card.hover, true);
  assert.equal(frame(), 0);
  delete card.video.defaultScreen;
  assert.equal(card.hover, false);
});

test('invalid defaults, missing frames and failed imports never produce an invalid offset', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { card, frame } = thumbnail();
  card.video.defaultScreen = 5;
  assert.equal(frame(), undefined);
  assert.equal(card.hover, false);
  card.mouseEntered();
  t.mock.timers.tick(750);
  card.video.screens = 0;
  t.mock.timers.tick(750);
  assert.equal(frame(), undefined);
  assert.equal(card.percentOffset, 0);
  card.video = { ...card.video, screens: 5, metadataImportFailed: true };
  card.mouseEntered();
  t.mock.timers.tick(750);
  assert.equal(frame(), undefined);
  assert.equal(card.hover, false);
});

test('default selection and double-click playback use the displayed frame, including frame zero', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { card, images, item, settings } = thumbnail();
  // Use the real gallery click and playback handlers without bootstrapping a desktop window.
  const { HomeComponent } = require('../src/app/components/home.component');
  const played: number[] = [];
  const home = Object.assign(Object.create(HomeComponent.prototype), {
    settingsButtons: { doubleClickMode: { toggled: true }, openAtTimestamp: { toggled: true } },
    appState: { preferredVideoPlayer: 'player' },
    imageElementService: images,
    filePathService: {
      getAvailableImageLocation: () => item,
      projectToAvailableImageLocation: () => item,
      getPathFromImageLocation: () => 'sample',
    },
    assignSelectedFile: () => undefined,
    updateCurrentClickedItem: () => undefined,
    electronService: { ipcRenderer: {
      send: (channel: string, _video: unknown, timestamp: number) => {
        assert.equal(channel, 'open-media-file-at-timestamp');
        played.push(timestamp);
      },
    } },
  });
  card.videoClick.subscribe(event => home.handleClick(event, item));
  // A standalone cover may be a custom image unrelated to any filmstrip frame.
  settings.cycle = settings.scrub = false;
  card.mouseEntered();
  card.clickVideo({ ctrlKey: true, shiftKey: true } as PointerEvent, true);
  assert.equal(item.defaultScreen, undefined);
  assert.equal(images.finalArrayNeedsSaving, false);
  card.clickVideo({} as PointerEvent, true);
  assert.deepEqual(played, [0]);
  card.mouseLeft();

  settings.cycle = true;
  card.mouseEntered();
  home.catalogueAccessMode = 'read-only';
  card.clickVideo({ ctrlKey: true, shiftKey: true } as PointerEvent, true);
  assert.equal(item.defaultScreen, undefined);
  home.catalogueAccessMode = 'read-write';
  for (const index of [0, 1, 2, 3, 4, 0]) {
    card.clickVideo({ ctrlKey: true, shiftKey: true } as PointerEvent, true);
    assert.equal(item.defaultScreen, index);
    card.clickVideo({} as PointerEvent, true);
    t.mock.timers.tick(750);
  }
  assert.deepEqual(played, [0, 10, 20, 30, 40, 50, 10]);
  card.mouseLeft();
  assert.equal(card.percentOffset, 0);
});
