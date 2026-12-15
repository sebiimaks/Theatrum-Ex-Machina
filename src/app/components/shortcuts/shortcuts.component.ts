import { Component, HostListener, input } from '@angular/core';
import { ShortcutsService } from './shortcuts.service';
import type { ShortcutAction } from '../../../../interfaces/settings-object.interface';

@Component({
  standalone: false,
  selector: 'app-shortcuts',
  templateUrl: './shortcuts.component.html',
  styleUrls: ['./shortcuts.component.scss']
})
export class ShortcutsComponent {

  readonly macVersion = input<boolean>();

  isReadyToReceiveKey = false;
  shortcutToChange: ShortcutAction;

  @HostListener('keydown', ['$event'])
  handleThisEvent(event: KeyboardEvent): void {
    if (!this.isReadyToReceiveKey) {
      return;
    }

    if (event.key === 'Tab') {
      this.cancelShortcutChange();
      return;
    }

    // Handle capture before Home's document shortcuts, and prevent Enter or
    // Space from activating the focused button again after capture completes.
    event.preventDefault();
    event.stopPropagation();

    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) {
      return;
    }

    if (event.key !== 'Escape') {
      this.shortcutService.setNewKeyBinding(event.key, this.shortcutToChange);
    }
    this.cancelShortcutChange();
  }

  cancelShortcutChange(): void {
    this.isReadyToReceiveKey = false;
    this.shortcutToChange = undefined;
  }

  // Do not alphabetize!
  shortcutsInOrder: ShortcutAction[] = [
    'showThumbnails',    // 1
    'showFilmstrip',     // 2
    'showFullView',      // 3
    'showDetails',       // 4
    'showDetails2',      // 5
    'showFiles',         // 6
    'showClips',         // 7 - space after

    'focusOnFile',       // f
    'focusOnMagic',      // g
    'fuzzySearch',       // r - space after

    'makeSmaller',       // z
    'makeLarger',        // x
    'shuffleGalleryNow', // s - space after

    'toggleSettings',    // o
    'hideSidebar',       // b
    'clearAllFilters',   // 0
    'showTagTray',       // y
    'showAutoTags',      // t - space after

    'showMoreInfo',      // i
    'compactView',       // l
    'toggleMinimalMode', // k
    'darkMode',          // d - space after

    'startWizard',       // n - space after

    // 'quit',           // w - hardcoded in template
    // 'quit',           // q - hardcoded in template
  ];

  readonly shortcutSections: {
    heading: string;
    actions: ShortcutAction[];
  }[] = [
    {
      heading: 'SHORTCUTS.galleryViews',
      actions: this.shortcutsInOrder.slice(0, 7)
    },
    {
      heading: 'SHORTCUTS.searchFocus',
      actions: this.shortcutsInOrder.slice(7, 10)
    },
    {
      heading: 'SHORTCUTS.scalingOrder',
      actions: this.shortcutsInOrder.slice(10, 13)
    },
    {
      heading: 'SHORTCUTS.workspace',
      actions: this.shortcutsInOrder.slice(13, 18)
    },
    {
      heading: 'SHORTCUTS.layoutAppearance',
      actions: this.shortcutsInOrder.slice(18, 22)
    },
    {
      heading: 'WORKBENCH.catalogue',
      actions: this.shortcutsInOrder.slice(22)
    }
  ];

  constructor(
    public shortcutService: ShortcutsService
  ) { }

  changeThisShortcut(shortcutToChange: ShortcutAction): void {
    this.shortcutToChange = shortcutToChange;
    this.isReadyToReceiveKey = true;
  }

}
