import { Component, Input, input, output } from '@angular/core';

import type { AllowedScreenshotHeight, AllowedScreenshotHeightString } from '../../../../interfaces/final-object.interface';
import type { HistoryItem } from '../../../../interfaces/shared-interfaces';
import type { ImportStage } from '../../../../interfaces/electron-bridge';
import type { WizardOptions } from '../../../../interfaces/wizard-options.interface';

import { historyItemRemove, slowFadeIn } from '../../common/animations';

@Component({
  standalone: false,
  selector: 'app-wizard',
  templateUrl: './wizard.component.html',
  styleUrls: [
    '../settings.scss',
    '../buttons.scss',
    '../search-input.scss',
    '../wizard-button.scss',
    './wizard.component.scss'
  ],
  animations: [historyItemRemove, slowFadeIn]
})
export class WizardComponent {

  readonly clearRecentlyViewedHistory = output<void>();
  readonly hideWizard                 = output<void>();
  readonly importFresh                = output<void>();
  readonly loadFromFile               = output<void>();
  readonly openFromHistory            = output<number>();
  readonly removeFromHistory          = output<number>();
  readonly selectOutputDirectory      = output<void>();
  readonly selectSourceDirectory      = output<void>();

  readonly canCloseWizard = input<boolean>();
  readonly darkMode = input<boolean>(true);
  readonly importStage = input<ImportStage>();

  @Input() vhaFileHistory: HistoryItem[];
  @Input() wizard: WizardOptions;

  /**
   * Only allow characters and numbers for hub name
   * @param event key press event
   */
  public validateHubName(event: KeyboardEvent): boolean {
    const keyCode = event.charCode; // deprecated but it works
    if (keyCode === 32) {
      return true;
    } else if (48 <= keyCode && keyCode <= 57) {
      return true;
    } else if (65 <= keyCode && keyCode <= 90) {
      return true;
    } else if (97 <= keyCode && keyCode <= 122) {
      return true;
    }
    return false;
  }

  removeHistoryItem(mouseClick: PointerEvent, item: number) {
    mouseClick.stopPropagation();
    this.removeFromHistory.emit(item);
  }

  /**
   * Called on screenshot size dropdown select
   * @param pxHeightForImport - string of number of pixels for the height of each screenshot
   */
  selectScreenshotSize(pxHeightForImport: AllowedScreenshotHeightString | string): void {
    const height: AllowedScreenshotHeight = parseInt(pxHeightForImport, 10) as AllowedScreenshotHeight;
    this.wizard.screenshotSizeForImport = height;
  }

  /**
   * Called on screenshot size dropdown select
   * @param pxHeightForImport - string of number of pixels for the height of each screenshot
   */
  selectClipSize(pxHeightForImport: AllowedScreenshotHeightString | string): void {
    const height: AllowedScreenshotHeight = parseInt(pxHeightForImport, 10) as AllowedScreenshotHeight;
    this.wizard.clipHeight = height;
  }

  /**
   * Called on screenshot size dropdown select
   * @param screens - string of number of screenshots per video
   */
  selectNumOfScreens(screens: string): void {
    if (this.wizard.isFixedNumberOfScreenshots) {
      this.wizard.ssConstant = parseFloat(screens);
    } else {
      this.wizard.ssVariable = parseFloat(screens);
    }
  }

  /**
   * Called on screenshot options selection HTML
   * @param screens - string of number of snipppets per clip
   */
  selectNumOfClipSnippets(screens: string): void {
    this.wizard.clipSnippets = parseFloat(screens);
  }

  /**
   * Called on screenshot options selection HTML
   * @param length - string of number of seconds per snippet in each clip
   */
  selectLengthOfClipSnippets(length: string): void {
    this.wizard.clipSnippetLength = parseFloat(length);
  }

  /**
   * Sets the `isFixedNumberOfScreenshots` boolean
   * true = N screenshots per video
   * false = 1 screenshot per N minutes
   * @param bool boolean
   */
  setScreensPerVideo(bool: boolean): void {
    this.wizard.isFixedNumberOfScreenshots = bool;
  }

  preventNumberInputKeyboard(event: KeyboardEvent): void {
    const navigationKeys = [
      'Tab', 'Escape', 'Enter',
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
      'Home', 'End', 'PageUp', 'PageDown',
      'Control', 'Meta', 'Alt', 'Shift',
    ];
    if (event.ctrlKey || event.metaKey || navigationKeys.includes(event.key)) {
      return;
    }

    // Keep the existing restriction on direct typing while allowing keyboard
    // users to leave the field and adjust its bounded value with arrow keys.
    event.preventDefault();
  }

}
