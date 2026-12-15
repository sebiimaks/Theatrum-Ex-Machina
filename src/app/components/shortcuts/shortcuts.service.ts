import { Injectable } from '@angular/core';
import type { ShortcutAction } from '../../../../interfaces/settings-object.interface';
import type { SettingsButtonKey } from '../../common/settings-buttons';

@Injectable({ providedIn: 'root' })
export class ShortcutsService {

  regularShortcuts: SettingsButtonKey[] = [
    'compactView',
    'darkMode',
    'hideSidebar',
    'makeLarger',
    'makeSmaller',
    'showClips',
    'showDetails',
    'showDetails2',
    'showFiles',
    'showFilmstrip',
    'showFullView',
    'showMoreInfo',
    'showThumbnails',
    'shuffleGalleryNow',
    'clearAllFilters',
  ];

  // the mapping used in `home.component` in `handleKeyboardEvent`
  keyToActionMap: Map<string, ShortcutAction> = new Map([
    ['1', 'showThumbnails'],
    ['2', 'showFilmstrip'],
    ['3', 'showFullView'],
    ['4', 'showDetails'],
    ['5', 'showDetails2'],
    ['6', 'showFiles'],
    ['7', 'showClips'],
    ['b', 'hideSidebar'],
    ['d', 'darkMode'],
    ['f', 'focusOnFile'],
    ['g', 'focusOnMagic'],
    ['i', 'showMoreInfo'],
    ['k', 'toggleMinimalMode'],
    ['l', 'compactView'],
    ['n', 'startWizard'],
    ['o', 'toggleSettings'],
    ['q', 'quit'], // cannot be changed
    ['r', 'fuzzySearch'],
    ['s', 'shuffleGalleryNow'],
    ['t', 'showAutoTags'],
    ['w', 'quit'], // cannot be changed
    ['x', 'makeLarger'],
    ['y', 'showTagTray'],
    ['z', 'makeSmaller'],
    ['0', 'clearAllFilters'],
  ]);

  // used in template to show key-shortcut connection (excludes quit: `q` and `w`)
  actionToKeyMap: Map<ShortcutAction, string> = new Map([
    ['compactView', 'l'],
    ['darkMode', 'd'],
    ['focusOnFile', 'f'],
    ['focusOnMagic', 'g'],
    ['fuzzySearch', 'r'],
    ['hideSidebar', 'b'],
    ['makeLarger', 'x'],
    ['makeSmaller', 'z'],
    ['showAutoTags', 't'],
    ['showClips', '7'],
    ['showDetails', '4'],
    ['showDetails2', '5'],
    ['showFiles', '6'],
    ['showFilmstrip', '2'],
    ['showFullView', '3'],
    ['showMoreInfo', 'i'],
    ['showTagTray', 'y'],
    ['showThumbnails', '1'],
    ['shuffleGalleryNow', 's'],
    ['startWizard', 'n'],
    ['toggleMinimalMode', 'k'],
    ['toggleSettings', 'o'],
    ['clearAllFilters', '0'],
    // quit -> q
    // quit -> w
  ]);

  constructor() { }

  /**
   * Restore user's preferred keys
   * @param keyToAction
   */
  initializeFromSaved(
    keyToAction: Map<string, ShortcutAction> | Record<string, ShortcutAction>,
    settingsSchemaVersion = 0,
  ): void {
    const bindings = keyToAction instanceof Map ? [...keyToAction] : Object.entries(keyToAction);
    this.actionToKeyMap.clear();
    this.keyToActionMap.clear();

    for (const [key, value] of bindings) {
      this.actionToKeyMap.set(value, key);
      this.keyToActionMap.set(key, value);
    }

    // Versioned settings already supported Clear all filters. A missing binding
    // there means the user removed it, even when the default key is available.
    if (settingsSchemaVersion < 1 && !this.keyToActionMap.has('0') && !this.actionToKeyMap.has('clearAllFilters')) {
      this.keyToActionMap.set('0', 'clearAllFilters');
      this.actionToKeyMap.set('clearAllFilters', '0');
    }
  }

  /**
   * Create new key binding
   * removes old key binding too
   */
  setNewKeyBinding(key: string, action: ShortcutAction): void {

    if (!key.match(/^[0-9a-z]/)) { // only allow alphanumeric
      return;
    }

    if (key === 'w' || key === 'q') { // prevent system changing default close shortcut
      return;
    }

    const oldKey = this.actionToKeyMap.get(action);
    const oldAction = this.keyToActionMap.get(key);

    this.keyToActionMap.delete(oldKey);
    this.actionToKeyMap.delete(oldAction);
    // Pressing the assigned key again is the shortcut editor's remove gesture.
    if (oldKey !== key) {
      this.keyToActionMap.set(key, action);
      this.actionToKeyMap.set(action, key);
    }

  }

}
