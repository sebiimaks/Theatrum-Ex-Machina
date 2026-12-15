import { Component, inject, input } from '@angular/core';

import type { ImageElement } from '../../../../interfaces/final-object.interface';
import { GalleryKeyboardDirective } from './gallery-keyboard.directive';

/** A separate, named control keeps the card's other buttons independently accessible. */
@Component({
  standalone: false,
  selector: 'app-gallery-preview',
  template: `
    @if (gallery) {
      @let item = video();
      @let folder = item.cleanName === '*FOLDER*';
      <button type="button" class="gallery-preview"
        [attr.aria-label]="folder
          ? (item.fileName === '*UP*' ? ('SHORTCUTS.parentFolder' | translate) : ('DIALOG.folder' | translate) + ' · ' + item.fileName)
          : ((gallery.batchTagging() ? 'WORKBENCH.select' : 'WORKBENCH.play') | translate) + ' · ' + (item.cleanName || item.fileName)
            + (!gallery.batchTagging() && gallery.selectedVideo() === item ? ' · ' + ('WORKBENCH.selected' | translate) : '')"
        [attr.aria-pressed]="!folder && gallery.batchTagging() ? !!item.selected : null"
        aria-keyshortcuts="Enter Space"
        (contextmenu)="gallery.contextMenu($event, item)"
        (keydown)="gallery.keydown($event, item, frame())"
        (click)="$event.stopPropagation(); gallery.activate(item, frame(), false)"
      ></button>
    }
  `,
  styles: [`
    :host { display: contents; }
    /* Leave pointer clicks, drag and scrubbing on the existing surfaces.
       Assistive activation still reaches the button. */
    .gallery-preview {
      background: transparent;
      /* Keep the card's outer selection accent visible under keyboard focus. */
      border: 3px solid transparent;
      box-sizing: border-box;
      border-radius: 7px;
      height: 100%;
      inset: 0;
      padding: 0;
      pointer-events: none;
      position: absolute;
      width: 100%;
      z-index: 5;
    }
    .gallery-preview:focus {
      box-shadow: inset 0 0 0 5px #112529;
      outline: 2px solid #fff;
      outline-offset: -7px;
    }
  `],
})
export class GalleryPreviewComponent {
  readonly gallery = inject(GalleryKeyboardDirective, { optional: true });
  readonly video = input.required<ImageElement>();
  readonly frame = input<number>();
}
