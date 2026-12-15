import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { test } from 'node:test';
import { join } from 'path';

import { formatSystemCounts, setSystemLanguage, systemMessages } from './system-messages';
import { LanguageLookup } from '../src/app/common/languages';
import { SettingsButtons } from '../src/app/common/settings-buttons';
import {
  getSettingsWorkspaceSections,
  SettingsActionKeys,
  SettingsDestructiveKeys,
  SettingsViewKeys,
  SettingsWorkspaceCategories,
} from '../src/app/common/settings-workspace';
import type { SettingsCategoryId } from '../src/app/common/settings-workspace';

const english: Record<string, Record<string, string>> = JSON.parse(readFileSync(join(__dirname, '../i18n/en.json'), 'utf8'));
const translate = (key: string): string => {
  const [section, message] = key.split('.');
  return english[section]?.[message] || key;
};
const search = (query: string, category: SettingsCategoryId = 'appearance') => (
  getSettingsWorkspaceSections(category, query, SettingsButtons, translate)
);

test('every language provides nonempty text and the expected parameters for each message', () => {
  const parameters = (value: string, key: string): string[] => {
    const parameter = /\{\{\s*(\w+)\s*\}\}/g;
    assert.doesNotMatch(value.replace(parameter, ''), /[{}]/, key + ' has malformed interpolation');
    return Array.from(value.matchAll(parameter), match => match[1]).sort();
  };

  for (const [locale, translations] of Object.entries(LanguageLookup)) {
    for (const [section, messages] of Object.entries(english)) {
      const translated = translations[section];
      assert.ok(translated && typeof translated === 'object', `${locale} must include ${section}`);
      if (section === 'WORKBENCH') {
        assert.deepEqual(Object.keys(translated).sort(), Object.keys(messages).sort(), locale + ' Workbench keys');
      }
      for (const [key, source] of Object.entries(messages)) {
        const name = `${locale}.${section}.${key}`;
        const value = translated[key];
        assert.ok(typeof value === 'string' && value.trim(), name + ' must have text');
        assert.deepEqual(parameters(value, name), parameters(source, key), name + ' must preserve parameters');
      }
    }
  }
});

test('native prompts use the same bundled language and reject arbitrary text and paths', () => {
  const sharedMessages = systemMessages;
  for (const file of ['main.ts', 'node/main-ipc.ts']) {
    const source = readFileSync(join(__dirname, '..', file), 'utf8');
    for (const [, key] of source.matchAll(/\bsystemMessages\.(\w+)/g)) {
      assert.ok(english.SYSTEM[key], file + ' missing native message ' + key);
    }
  }
  for (const [locale, translations] of Object.entries(LanguageLookup)) {
    assert.equal(setSystemLanguage(locale), true);
    assert.deepEqual(sharedMessages, translations.SYSTEM);
    const group = formatSystemCounts(systemMessages.folderGroup, { group: 2, total: 17 });
    assert.ok(group.includes('2') && group.includes('17'));
    assert.notEqual(systemMessages.allowFolders, systemMessages.skipFolders);
    assert.notEqual(systemMessages.allowWatch, systemMessages.skipWatch);
    assert.notEqual(systemMessages.deleteForever, systemMessages.trashAction);
    assert.notEqual(systemMessages.quitUnsaved, systemMessages.keepWorking);
  }
  const previous = { ...sharedMessages };
  for (const invalid of [undefined, null, 42, 'constructor', '__proto__', '../en', 'xx', { cancel: 'Overwrite' }]) {
    assert.equal(setSystemLanguage(invalid), false);
    assert.deepEqual(sharedMessages, previous);
  }
  assert.equal(setSystemLanguage('en'), true);
  assert.deepEqual(sharedMessages, english.SYSTEM);
});

test('organizes all 95 persisted settings exactly once across the settings workspace', () => {
  const keys = SettingsWorkspaceCategories.flatMap((category) => category.sections.flatMap((section) => section.buttonKeys));
  assert.equal(keys.length, 95);
  assert.equal(new Set(keys).size, keys.length);
  assert.deepEqual([...keys].sort(), Object.keys(SettingsButtons).sort());
  assert.equal(new Set(SettingsWorkspaceCategories.map((category) => category.id)).size, 11);
  assert.deepEqual(SettingsWorkspaceCategories.filter((category) => !category.sections.length).map((category) => category.id), ['library', 'shortcuts']);
});

test('an empty search only shows the active category including its custom controls', () => {
  assert.ok(search('', 'gallery').every((section) => section.categoryId === 'gallery'));
  assert.deepEqual(search('   ', 'appearance').map((section) => section.id), ['interface', 'app-zoom', 'language']);
  assert.deepEqual(search('', 'library'), []);
  assert.deepEqual(search('', 'shortcuts'), []);
  assert.equal(search('', 'playback').find((section) => section.kind === 'player')?.categoryId, 'playback');
  assert.equal(search('', 'import').find((section) => section.kind === 'extensions')?.categoryId, 'import');
  assert.equal(search('', 'about').find((section) => section.kind === 'about')?.categoryId, 'about');
});

test('search finds localized titles, descriptions and explanatory text in every category', () => {
  const expected = {
    'BUTTONS.openAtTimestampDescription': 'Reprendre la lecture',
    'BUTTONS.openAtTimestampHint': 'Début précis',
    'BUTTONS.openAtTimestampMoreInfo': 'Commencer à la position sélectionnée',
  };
  const lookup = (key: string): string => expected[key] || translate(key);
  for (const query of ['reprendre', '  PRECIS  ', 'position selectionnee']) {
    const results = getSettingsWorkspaceSections('maintenance', query, SettingsButtons, lookup);
    assert.deepEqual(results.flatMap((section) => section.buttonKeys), ['openAtTimestamp']);
    assert.equal(results[0].categoryId, 'playback');
  }
});

test('custom player, extension, language, zoom and about controls participate in search', () => {
  const queries = [
    ['SETTINGS.preferredPlayer', 'player'],
    ['SETTINGS.additionalExtensions', 'extensions'],
    ['SETTINGS.changeLanguage', 'language'],
    ['SETTINGS.changeAppZoom', 'zoom'],
    ['WORKBENCH.settingsCredits', 'about'],
  ];
  for (const [key, kind] of queries) {
    assert.ok(search(translate(key), 'gallery').some((section) => section.kind === kind), `${kind} must be searchable`);
  }
});

test('search preserves setting values and toolbar visibility and includes hidden controls', () => {
  const buttons = structuredClone(SettingsButtons);
  buttons.openAtTimestamp.hidden = true;
  buttons.openAtTimestamp.toggled = false;
  const before = structuredClone(buttons);
  const results = getSettingsWorkspaceSections('gallery', 'open at timestamp', buttons, translate);
  assert.ok(results.some((section) => section.buttonKeys.includes('openAtTimestamp')));
  assert.deepEqual(buttons, before);
  assert.deepEqual(search('no-setting-has-this-unmatched-name'), []);
});

test('search never passes absent setting titles to the translation service', () => {
  assert.equal(SettingsButtons.sortOptionAlphabetical.title, '');
  const rejectEmptyKeys = (key: string): string => {
    assert.ok(key, 'TranslateService.instant rejects an empty key');
    return translate(key);
  };
  const sortingResults = getSettingsWorkspaceSections('appearance', 'alphabetical', SettingsButtons, rejectEmptyKeys);
  assert.ok(sortingResults.some((section) => section.buttonKeys.includes('sortOptionAlphabetical')));
  assert.deepEqual(getSettingsWorkspaceSections('appearance', 'rescan', SettingsButtons, rejectEmptyKeys), []);
});

test('imperative actions and gallery choices are represented separately from boolean switches', () => {
  for (const action of ['clearHistory', 'resetSettings', 'resetTimesPlayed', 'resetLastPlayed', 'makeSmaller', 'makeLarger', 'playPlaylist', 'shuffleGalleryNow', 'startWizard', 'clearAllFilters']) {
    assert.ok(SettingsActionKeys.includes(action as typeof SettingsActionKeys[number]));
  }
  assert.equal(SettingsViewKeys.length, 7);
  assert.ok(SettingsViewKeys.every((key) => !SettingsActionKeys.includes(key)));
});

test('offers Last Played reset directly below Times Played reset in Maintenance', () => {
  const maintenance = search('', 'maintenance').find((section) => section.id === 'maintenance');
  assert.ok(maintenance);
  assert.equal(maintenance.buttonKeys.indexOf('resetLastPlayed'), maintenance.buttonKeys.indexOf('resetTimesPlayed') + 1);
  assert.ok(SettingsDestructiveKeys.includes('resetLastPlayed'));
  assert.deepEqual(search('reset last played').flatMap((section) => section.buttonKeys), ['resetLastPlayed']);
  assert.equal(translate(SettingsButtons.resetLastPlayed.title), 'Reset Last Played');
  assert.match(translate(SettingsButtons.resetLastPlayed.description), /current hub/);
  assert.match(translate(SettingsButtons.resetLastPlayed.moreInfo), /without changing times played/);
});

test('privacy choices are searchable in Maintenance and translated in every language', () => {
  for (const query of ['privacy', 'system recent documents', 'FFmpeg', 'video path']) {
    const section = search(query).find(result => result.kind === 'privacy');
    assert.equal(section?.categoryId, 'maintenance');
    assert.deepEqual(section.buttonKeys, []);
  }
  for (const [locale, language] of Object.entries(LanguageLookup)) {
    for (const key of ['privacy', 'systemRecentDocuments', 'systemRecentDocumentsHelp', 'systemThumbnailFallback',
      'systemThumbnailFallbackHelp', 'privacyRetry', 'privacyUnavailable', 'privacySessionOnly', 'privacySaveFailed']) {
      assert.ok(language.SETTINGS[key]?.trim(), locale + ' is missing SETTINGS.' + key);
    }
  }
});
