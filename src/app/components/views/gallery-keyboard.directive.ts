import { Directive, ElementRef, input, output } from '@angular/core';
import { VirtualScrollerComponent } from '@iharbeck/ngx-virtual-scroller';

import type { ImageElement } from '../../../../interfaces/final-object.interface';

export interface GalleryAction {
  item: ImageElement;
  action: 'select' | 'play' | 'folder';
  frame?: number;
}

function galleryDestination(key: string, index: number, columns: number, count: number): number {
  switch (key) {
    case 'Home': return 0;
    case 'End': return count - 1;
    case 'ArrowLeft': return Math.max(0, index - 1);
    case 'ArrowRight': return Math.min(count - 1, index + 1);
    case 'ArrowUp': return index >= columns ? index - columns : index;
    case 'ArrowDown': return Math.floor(index / columns) === Math.floor((count - 1) / columns)
      ? index : Math.min(count - 1, index + columns);
    default: return index;
  }
}

/** Scope navigation to the virtual gallery. Tray previews and dialogs are separate. */
@Directive({
  standalone: false,
  selector: 'virtual-scroller[appGalleryKeyboard]',
})
export class GalleryKeyboardDirective {
  readonly selectedVideo = input<ImageElement>();
  readonly batchTagging = input(false);
  readonly galleryAction = output<GalleryAction>();
  readonly galleryMenu = output<{ event: PointerEvent; item: ImageElement }>();
  private request = 0;

  constructor(
    private readonly scroller: VirtualScrollerComponent,
    private readonly host: ElementRef<HTMLElement>,
  ) { }

  private currentPosition(item: ImageElement): number {
    const { viewPortItems, viewPortInfo, items } = this.scroller;
    const position = viewPortItems.indexOf(item);
    return position >= 0 && items[viewPortInfo.startIndexWithBuffer + position] === item ? position : -1;
  }

  activate(item: ImageElement, frame: number | undefined, select: boolean): void {
    if (this.currentPosition(item) < 0) { return; }
    this.galleryAction.emit({
      item,
      frame: Number.isInteger(frame) && frame >= 0 && frame < item.screens ? frame : undefined,
      action: item.cleanName === '*FOLDER*' ? 'folder' : select || this.batchTagging() ? 'select' : 'play',
    });
  }

  contextMenu(event: PointerEvent, item: ImageElement): void {
    // Keyboard context menus target the focused button, not the pointer surface.
    event.stopPropagation();
    event.preventDefault();
    if (item.cleanName !== '*FOLDER*' && this.currentPosition(item) >= 0) {
      this.galleryMenu.emit({ event, item });
    }
  }

  keydown(event: KeyboardEvent, item: ImageElement, frame?: number): void {
    if (event.defaultPrevented) { return; }
    const activation = event.key === ' ' || event.key === 'Enter';
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      // The document shortcut handler owns Ctrl+Space, including its native default.
      const shortcut = event.ctrlKey && event.key === ' ' && !event.repeat && !event.isComposing
        && !event.altKey && !event.shiftKey && !event.metaKey;
      if (activation && !shortcut) { event.preventDefault(); }
      return;
    }
    if (activation) {
      // Suppress the native button click, including auto-repeat while held.
      event.preventDefault();
      if (!event.repeat) { this.activate(item, frame, event.key === ' '); }
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { return; }
    event.preventDefault();
    this.move(event.currentTarget as HTMLElement, item, event.key);
  }

  /** Recently played can move the activated card outside the mounted rows. */
  followPlayback(item: ImageElement): void {
    const gallery = this.host.nativeElement;
    const origin = gallery.ownerDocument.activeElement;
    const position = this.currentPosition(item);
    if (position < 0 || gallery.querySelectorAll('button.gallery-preview')[position] !== origin) { return; }
    const previous = this.scroller.items;
    const request = ++this.request;
    requestAnimationFrame(() => {
      const items = this.scroller.items;
      if (request !== this.request || items === previous || !this.canRestoreFocus(origin)) { return; }
      const index = items.indexOf(item);
      if (index < 0) { return; }
      // Angular may move or unmount the original button during the scroller's refresh.
      gallery.focus({ preventScroll: true });
      this.focusIndex(gallery, index, 1);
    });
  }

  /** Keep focus within the gallery while the folder's cards are replaced. */
  focusAfterFolderChange(previousPath?: string): void {
    const gallery = this.host.nativeElement;
    const previousItems = this.scroller.items;
    const request = ++this.request;
    gallery.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const items: ImageElement[] = this.scroller.items;
      if (request !== this.request || !gallery.isConnected || gallery.ownerDocument.activeElement !== gallery
          || items === previousItems || !items.length) { return; }
      const index = previousPath
        ? items.findIndex(item => item.cleanName === '*FOLDER*' && item.partialPath === previousPath)
        : 0;
      this.focusIndex(gallery, Math.max(0, index), 1);
    });
  }

  private move(origin: HTMLElement, item: ImageElement, key: string): void {
    const gallery = this.host.nativeElement;
    const scroller = this.scroller;
    const position = this.currentPosition(item);
    if (position < 0) { return; }
    const current = scroller.viewPortInfo.startIndexWithBuffer + position;

    const mounted = gallery.querySelectorAll<HTMLButtonElement>('button.gallery-preview');
    if (mounted[position] !== origin) { return; }
    // Match the scroller's measured wrap group rather than assuming the
    // configured thumbnail count fits in a resized window.
    let columns = 1;
    const top = mounted[0].getBoundingClientRect().top;
    while (columns < mounted.length && Math.abs(mounted[columns].getBoundingClientRect().top - top) < 1) {
      columns++;
    }

    const index = galleryDestination(key, current, columns, scroller.items.length);
    if (index !== current) { this.focusIndex(origin, index, columns); }
  }

  private canRestoreFocus(origin: Element): boolean {
    const gallery = this.host.nativeElement;
    const doc = gallery.ownerDocument;
    return gallery.isConnected && (doc.activeElement === origin || (!origin.isConnected && doc.activeElement === doc.body));
  }

  private focusIndex(origin: Element, index: number, columns: number): void {
    const gallery = this.host.nativeElement;
    const scroller = this.scroller;
    const items = scroller.items;
    const target = items[index];
    const request = ++this.request;
    const focus = () => {
      // Filtering, changing hubs, or tabbing away cancels a pending move.
      if (this.request !== request || scroller.items !== items || items[index] !== target
          || !this.canRestoreFocus(origin)) { return; }
      const offset = index - scroller.viewPortInfo.startIndexWithBuffer;
      if (scroller.viewPortItems[offset] !== target) { return; }
      const button = gallery.querySelectorAll<HTMLButtonElement>('button.gallery-preview')[offset];
      button?.focus({ preventScroll: true });
      button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };

    if (scroller.viewPortItems[index - scroller.viewPortInfo.startIndexWithBuffer] === target) {
      focus();
    } else {
      const rowStart = index - index % columns;
      // The scroller publishes its next slice before Angular paints the buttons.
      scroller.scrollToIndex(rowStart, true, 0, 0, () => requestAnimationFrame(focus));
    }
  }
}
