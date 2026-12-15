import type { AppStateInterface } from '../src/app/common/app-state';
import type { SettingsButtonKey } from '../src/app/common/settings-buttons';
import type { HistoryItem } from './shared-interfaces';
import type { WizardOptions } from './wizard-options.interface';

export interface SettingsButtonSavedProperties {
  hidden: boolean;
  toggled: boolean;
}

export const CURRENT_SETTINGS_SCHEMA_VERSION = 1;

export function shouldRevealCompactCleanNameToolbar(settingsSchemaVersion: unknown): boolean {
  return typeof settingsSchemaVersion !== 'number'
    || !Number.isFinite(settingsSchemaVersion)
    || settingsSchemaVersion < CURRENT_SETTINGS_SCHEMA_VERSION;
}

export type CustomShortcutAction = 'focusOnFile'
  | 'focusOnMagic'
  | 'fuzzySearch'
  | 'quit'
  | 'showAutoTags'
  | 'showTagTray'
  | 'startWizard'
  | 'toggleMinimalMode'
  | 'toggleSettings';

export type ShortcutAction = SettingsButtonKey | CustomShortcutAction;

/** JSON stores key assignments as properties. Older settings can omit them. */
export type SavedSettings = Omit<SettingsObject, 'shortcuts'> & {
  shortcuts?: Record<string, ShortcutAction>;
};

export interface SettingsObject {
  appState: AppStateInterface;
  buttonSettings: Record<SettingsButtonKey, SettingsButtonSavedProperties>;
  settingsSchemaVersion?: number;
  shortcuts: Map<string, ShortcutAction>;
  vhaFileHistory: HistoryItem[];
  wizardOptions: WizardOptions;
}
