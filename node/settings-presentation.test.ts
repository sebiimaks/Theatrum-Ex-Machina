import { strict as assert } from 'assert';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { test } from 'node:test';
import { join } from 'path';

import {
  SettingsButtons,
} from '../src/app/common/settings-buttons';
import { SettingsWorkspaceCategories } from '../src/app/common/settings-workspace';

const repositoryRoot = join(__dirname, '..');

function source(path: string): string {
  return readFileSync(join(repositoryRoot, path), 'utf8');
}

test('presents every setting exactly once in categorized responsive settings cards', () => {
  const template = source('src/app/components/settings/settings.component.html');
  const styles = source('src/app/components/settings/settings.component.scss');
  const sectionKeys = SettingsWorkspaceCategories.flatMap((category) => (
    category.sections.flatMap((section) => section.buttonKeys)
  ));

  assert.equal(sectionKeys.length, Object.keys(SettingsButtons).length);
  assert.equal(new Set(sectionKeys).size, sectionKeys.length);
  assert.deepEqual([...sectionKeys].sort(), Object.keys(SettingsButtons).sort());
  assert.match(template, /@for \(section of sections; track section\.id\)/);
  assert.match(template, /class="settings-card" \[attr\.aria-labelledby\]="'settings-section-' \+ section\.id"/);
  assert.match(template, /class="settings-card__toolbar-label"/);
  assert.match(template, /@if \(searchQuery\(\)\.trim\(\) && !sections\.length/);
  assert.doesNotMatch(template, /<br\s*\/?\s*>/i);
  assert.match(styles, /grid-template-columns:\s*minmax\(0, 1fr\) 90px 36px/);
  assert.match(styles, /@media \(max-width: 600px\)[\s\S]*\.settings-row__copy\s*\{\s*grid-column:\s*1 \/ -1/);
});

test('optionally shows clean names inside compact thumbnails without changing card dimensions', () => {
  const homeTemplate = source('src/app/components/home.component.html');
  const thumbnailTemplate = source('src/app/components/views/thumbnail/thumbnail.component.html');
  const thumbnailComponent = source('src/app/components/views/thumbnail/thumbnail.component.ts');
  const thumbnailStyles = source('src/app/components/views/thumbnail/thumbnail.component.scss');
  const galleryStyles = source('src/app/components/views/workbench-gallery.scss');
  const settingsTemplate = source('src/app/components/settings/settings.component.html');
  const settingsStyles = source('src/app/components/settings/settings.component.scss');
  const english = JSON.parse(source('i18n/en.json'));
  const layoutSection = SettingsWorkspaceCategories.find((category) => category.id === 'gallery')
    ?.sections.find((section) => section.id === 'gallery-layout');

  assert.ok(layoutSection);
  assert.equal(
    layoutSection.buttonKeys.indexOf('showCleanNameInCompactView'),
    layoutSection.buttonKeys.indexOf('compactView') + 1,
  );
  assert.equal(SettingsButtons.showCleanNameInCompactView.toggled, false);
  assert.equal(SettingsButtons.showCleanNameInCompactView.hidden, false);
  assert.equal(SettingsButtons.showCleanNameInCompactView.iconName, 'icon-show-filenames');
  assert.equal(SettingsButtons.showCleanNameInCompactView.settingsNested, true);
  assert.equal(
    english.BUTTONS.showCleanNameInCompactViewDescription,
    'Show clean name in compact view',
  );
  assert.match(settingsTemplate, /\[class\.settings-row--nested\]/);
  assert.match(settingsStyles, /\.settings-row--nested/);

  assert.equal((homeTemplate.match(/\[showCleanNameInCompactView\]/g) || []).length, 1);
  assert.match(
    homeTemplate,
    /\[showCleanNameInCompactView\]="settingsButtons\['showCleanNameInCompactView'\]\.toggled"/,
  );
  assert.match(thumbnailComponent, /showCleanNameInCompactView = input\(false\)/);
  assert.match(
    thumbnailTemplate,
    /compactView\(\) && showCleanNameInCompactView\(\) && video\.cleanName/,
  );
  assert.match(thumbnailTemplate, /class="rez compact-clean-name"/);
  assert.match(
    thumbnailTemplate,
    /\[attr\.title\]="compactView\(\) && showCleanNameInCompactView\(\) \? video\.cleanName : null"/,
  );
  assert.match(
    thumbnailStyles,
    /\.compact-clean-name\s*\{[^}]*pointer-events:\s*none[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/,
  );
  assert.equal((thumbnailTemplate.match(/\[class\.compact-meta-line\]/g) || []).length, 2);
  assert.match(
    galleryStyles,
    /\.compact-meta-line\s*\{[^}]*bottom:\s*22px/,
  );

  assert.match(
    thumbnailTemplate,
    /\[class\.playlist-icon--after-heart\]="showFavorites\(\)"/,
  );
  const playlistRule = galleryStyles.match(/\.playlist-icon\s*\{([^}]*)\}/)?.[1];
  assert.ok(playlistRule);
  assert.match(playlistRule, /left:\s*5px/);
  assert.match(galleryStyles, /\.workbench-gallery-action\s*\{[^}]*height:\s*26px[\s\S]*top:\s*5px/);
  assert.doesNotMatch(playlistRule, /bottom:|right:/);
  assert.match(
    galleryStyles,
    /\.playlist-icon--after-heart\s*\{[^}]*left:\s*35px/,
  );
});

test('keeps native setting controls, independent toolbar visibility, and custom controls wired', () => {
  const template = source('src/app/components/settings/settings.component.html');
  const sections = SettingsWorkspaceCategories.flatMap((category) => category.sections);

  assert.match(template, /role="switch"[\s\S]*\[attr\.aria-checked\]="settingsButtons\[buttonKey\]\.toggled" \(click\)="toggleButton\.emit\(buttonKey\)"/);
  assert.match(template, /\[attr\.aria-labelledby\]="'setting-label-' \+ buttonKey"/);
  assert.match(template, /class="settings-pin"[\s\S]*\[attr\.aria-pressed\]="!settingsButtons\[buttonKey\]\.hidden"[\s\S]*\(click\)="toggleHideButton\.emit\(buttonKey\)"/);
  assert.match(template, /@if \(isAction\(buttonKey\)\)/);
  assert.match(template, /@else if \(isView\(buttonKey\)\)/);
  assert.equal((template.match(/\(click\)="toggleButton\.emit\(buttonKey\)"/g) || []).length, 3);
  assert.equal((template.match(/\(click\)="toggleHideButton\.emit\(buttonKey\)"/g) || []).length, 1);
  assert.match(template, /\(click\)="chooseDefaultVideoPlayer\.emit\(\)"/);
  assert.match(template, /\(click\)="appState\.preferredVideoPlayer = ''"/);
  assert.doesNotMatch(template, /\[\(ngModel\)\]="appState\.videoPlayerArgs"/);
  assert.match(template, /\[\(ngModel\)\]="additionalInput"/);
  assert.match(template, /\(click\)="editAdditionalExtensions\(\)"/);
  assert.match(template, /\(click\)="applyAdditionalExtensions\(\)"/);
  assert.match(template, /\(click\)="decreaseZoomLevel\.emit\(\)"/);
  assert.match(template, /\(click\)="resetZoomLevel\.emit\(\)"/);
  assert.match(template, /\(click\)="increaseZoomLevel\.emit\(\)"/);
  assert.match(template, /\[attr\.aria-label\]="'WORKBENCH\.decreaseZoom' \| translate"[^>]*><span aria-hidden="true">−<\/span>/);
  assert.match(template, /\[attr\.aria-label\]="'WORKBENCH\.increaseZoom' \| translate"[^>]*><span aria-hidden="true">\+<\/span>/);
  assert.equal(sections.filter((section) => section.heading === 'SETTINGS.changeAppZoom' && section.kind === 'zoom').length, 1);
  assert.equal(sections.filter((section) => section.heading === 'SETTINGS.changeLanguage' && section.kind === 'language').length, 1);
  assert.match(template, /<select id="settings-language" \[ngModel\]="appState\.language" \(ngModelChange\)="changeLanguage\.emit\(\$event\)">/);
  assert.match(template, /<option \[value\]="language\[0\]">\{\{ language\[1\] \}\}<\/option>/);
  assert.match(template, /openExternalLink\(\$event, 'https:\/\/github\.com\/sebiimaks\/Theatrum-Ex-Machina'\)/);
});

test('uses one keyboard-accessible vertical settings navigation with all eleven categories', () => {
  const template = source('src/app/components/home.component.html');
  const component = source('src/app/components/home.component.ts');

  assert.equal(SettingsWorkspaceCategories.length, 11);
  assert.deepEqual(SettingsWorkspaceCategories.map((category) => category.id), [
    'appearance', 'gallery', 'playback', 'search', 'sorting', 'tags',
    'library', 'import', 'shortcuts', 'maintenance', 'about',
  ]);
  assert.match(component, /settingsCategories = SettingsWorkspaceCategories/);
  assert.match(template, /@for \(category of settingsCategories; track category\.id\)/);
  assert.equal((template.match(/role="tab"/g) || []).length, 1);
  assert.match(template, /role="tablist" aria-orientation="vertical"/);
  assert.match(template, /role="tabpanel"/);
  assert.match(template, /\[attr\.aria-selected\]="settingCategory === category\.id"/);
  assert.match(template, /\[attr\.tabindex\]="settingCategory === category\.id \? 0 : -1"/);
  assert.equal((template.match(/onSettingsTabKeydown\(\$event\)/g) || []).length, 1);
  assert.match(component, /event\.key === 'ArrowDown'/);
  assert.match(component, /event\.key === 'ArrowUp'/);
  assert.match(component, /event\.key === 'ArrowRight'/);
  assert.match(component, /event\.key === 'ArrowLeft'/);
  assert.match(component, /event\.key === 'Home'/);
  assert.match(component, /event\.key === 'End'/);
  assert.match(component, /getElementById\('settings-tab-' \+ this\.settingCategory\)\?\.focus\(\)/);
  assert.match(template, /\[settingCategory\]="settingCategory"/);
  assert.match(template, /\[searchQuery\]="settingsSearchQuery"/);
  assert.match(template, /@if \(settingCategory === 'library' && !settingsSearchQuery\.trim\(\)\) \{[\s\S]*<app-statistics/);
  assert.match(template, /@if \(settingCategory === 'shortcuts' && !settingsSearchQuery\.trim\(\)\) \{[\s\S]*<app-shortcuts/);
});

test('keeps Current Hub operations inside three responsive ledger sections', () => {
  const template = source('src/app/components/statistics/statistics.component.html');
  const component = source('src/app/components/statistics/statistics.component.ts');
  const homeTemplate = source('src/app/components/home.component.html');
  const homeComponent = source('src/app/components/home.component.ts');
  const styles = source('src/app/components/statistics/statistics.component.scss');
  const toggleStyles = source('src/app/components/statistics/toggle.scss');

  assert.equal((template.match(/<section class="ledger-section/g) || []).length, 3);
  assert.match(template, /rescanFolder\(/);
  assert.match(template, /reconnectThisFolder\(/);
  assert.match(template, /regenerateFolderThumbnails\.emit\(/);
  assert.match(template, /addAnotherFolder\(/);
  assert.match(template, /cleanScreenshotFolder\(/);
  assert.doesNotMatch(template, /STATISTICS\.server/);
  assert.doesNotMatch(template, /startServer\(/);
  assert.doesNotMatch(template, /port-select|qrcode|server-unavailable/);
  assert.match(template, /<span class="ledger-number">03<\/span>[\s\S]*<h3>Catalogue Summary<\/h3>/);
  assert.match(template, /class="folder-row-actions"/);
  assert.match(template, /class="watch-folder-control"/);
  assert.match(template, /class="folder-disclosure"/);
  assert.match(template, /\[attr\.aria-expanded\]/);
  assert.match(template, /visibleFolderRows\(item\.key\)/);
  assert.match(template, /rescanFolder\(target\)/);
  assert.match(template, /regenerateFolderThumbnails\.emit\(target\)/);
  assert.match(template, /class="scan-on-addition-control"/);
  assert.match(template, /appState\(\)\.scanFoldersOnAddition/);
  assert.match(template, /class="generate-on-addition-control"/);
  assert.match(template, /appState\(\)\.generatePreviewsOnFolderAddition/);
  assert.match(template, /class="hide-empty-subdirectories-control"/);
  assert.match(template, /appState\(\)\.hideSubdirectoriesWithNoVideos/);
  assert.match(template, /class="ignore-subdirectory-control"/);
  assert.match(template, /@if \(!isRoot\) \{[\s\S]*class="ignore-subdirectory-control"/);
  assert.doesNotMatch(template, /@if \(!isRoot && removeFoldersMode\)/);
  assert.match(template, /toggleIgnoredSubdirectory\.emit\(target\)/);
  assert.match(template, /\[attr\.aria-pressed\]="row\.ignored"/);
  assert.match(template, /icon-eye-closed/);
  assert.match(template, /icon-eye-open/);
  assert.match(component, /node\.recursiveVideoCount > 0[\s\S]*node\.containsIgnoredScope/);
  assert.match(component, /'rescan-source-folder-scope',[\s\S]*generatePreviewsOnFolderAddition/);
  assert.match(homeTemplate, /\(toggleIgnoredSubdirectory\)="toggleIgnoredSubdirectory\(\$event\)"/);
  assert.match(homeComponent, /planIgnoredSourceFolderRemoval\(/);
  assert.match(homeComponent, /plan\.metadataAffectedEntryCount === 0/);
  assert.match(homeComponent, /openConfirmationDialog\(\{[\s\S]*tone: 'destructive'/);
  assert.match(homeComponent, /'update-source-folder-ignored-subdirectories'/);
  assert.match(
    source('i18n/en.json'),
    /"generatePreviewsOnFolderAddition": "Generate thumbnails\/clips when adding folder\/rescan"/,
  );
  assert.match(
    source('i18n/en.json'),
    /"hideSubdirectoriesWithNoVideos": "Hide subdirectories with no videos"/,
  );
  assert.match(template, /class="ledger-heading-line">Catalogue</);
  assert.match(template, /class="ledger-heading-line">File</);
  assert.match(template, /class="ledger-heading-line">Video</);
  assert.match(template, /class="ledger-heading-line">Location</);
  assert.match(template, /<span>Folders<\/span>/);
  assert.match(template, /<span>files<\/span>/);
  assert.match(styles, /\.ledger-heading-line\s*\{[^}]*display:\s*block/);
  assert.match(styles, /\.ledger-chip\s*\{[^}]*align-items:\s*center[^}]*justify-content:\s*center[^}]*text-align:\s*center/);
  assert.match(styles, /\.input-sources-row,[\s\S]*grid-template-columns:\s*minmax\(0, 1fr\) auto/);
  assert.match(styles, /\.folder-row-actions[\s\S]*grid-column:\s*2/);
  assert.match(styles, /\.folder-path-cell[\s\S]*grid-column:\s*1/);
  assert.match(styles, /\.input-sources-row-child/);
  assert.match(toggleStyles, /\.switch[\s\S]*position:\s*relative/);
  assert.doesNotMatch(toggleStyles, /\.switch\s*\{[^}]*position:\s*absolute/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*\.ledger-section[\s\S]*grid-template-columns:\s*1fr/);
});

test('keeps the legacy catalogue choices, read-only state, and compatibility export visible', () => {
  const statisticsTemplate = source('src/app/components/statistics/statistics.component.html');
  const statisticsComponent = source('src/app/components/statistics/statistics.component.ts');
  const homeTemplate = source('src/app/components/home.component.html');
  const homeComponent = source('src/app/components/home.component.ts');
  const catalogueOpenCoordinator = source('src/app/common/catalogue-open-coordinator.ts');
  const catalogueSession = source('interfaces/catalogue-session.ts');
  const translations = source('i18n/en.json');
  const identitySectionStart = statisticsTemplate.indexOf(
    '<section class="ledger-section identity-section">',
  );
  const videoLocationSectionStart = statisticsTemplate.indexOf(
    '<section class="ledger-section sources-section">',
  );
  const identitySection = statisticsTemplate.slice(identitySectionStart, videoLocationSectionStart);

  assert.ok(identitySectionStart >= 0);
  assert.ok(videoLocationSectionStart > identitySectionStart);
  assert.match(identitySection, /@if \(canExportVha2Copy\(\)\)/);
  assert.match(identitySection, /\(click\)="exportVha2Catalogue\.emit\(\)"/);
  assert.match(identitySection, /STATISTICS\.exportVha2CopyHint/);
  assert.match(identitySection, /STATISTICS\.exportVha2Copy/);
  assert.match(identitySection, /SYSTEM\.exportVha2CompatibilityWarning/);
  assert.match(statisticsComponent, /readonly exportVha2Catalogue = output<void>\(\)/);
  assert.match(statisticsComponent, /return !this\.catalogueReadOnly\(\)[\s\S]*\\\.scaena\$\/i/);
  assert.match(homeTemplate, /\(exportVha2Catalogue\)="exportVha2Catalogue\(\)"/);
  assert.match(homeTemplate, /\[catalogueReadOnly\]="catalogueReadOnly"/);
  assert.match(homeTemplate, /@if \(catalogueReadOnly\)[\s\S]*class="catalogue-read-only-badge"[\s\S]*role="status"/);
  assert.match(homeTemplate, /SYSTEM\.catalogueReadOnly/);

  assert.match(catalogueOpenCoordinator, /import type \{ CatalogueOpenIntent \} from .*interfaces\/catalogue-session/);
  assert.match(catalogueSession, /CatalogueAccessMode = 'read-only' \| 'read-write'/);
  assert.match(
    catalogueSession,
    /CatalogueOpenIntent = CatalogueAccessMode \| 'duplicate-scaena'/,
  );
  assert.match(homeComponent, /openChoiceDialog<LegacyCatalogueOpenChoice>/);
  const readOnlyChoice = homeComponent.indexOf("id: 'read-only'");
  const duplicateChoice = homeComponent.indexOf("id: 'duplicate-scaena'");
  assert.ok(readOnlyChoice >= 0);
  assert.ok(duplicateChoice > readOnlyChoice, 'Open Read Only must precede Save as .scaena.');
  assert.match(homeComponent.slice(duplicateChoice, duplicateChoice + 260), /primary: true/);
  assert.match(homeComponent, /public async exportVha2Catalogue\(\): Promise<void>/);
  assert.match(homeComponent, /'export-vha2-catalogue'/);

  assert.match(translations, /"catalogueReadOnly": "Read Only"/);
  assert.match(translations, /"legacyCatalogueReadOnlyLabel": "Open Read Only"/);
  assert.match(translations, /"legacyCatalogueDuplicateLabel": "Save as \.scaena"/);
  assert.match(translations, /"exportVha2Copy": "Export \.vha2 Copy…"/);
  assert.match(translations, /"exportVha2CompatibilityWarning": "The compatibility copy excludes Date Added/);
  assert.match(translations, /"catalogueReadOnlyNote": "This legacy catalogue is open read only\.[^"]*source-media changes are disabled and will not be saved\."/);
});

test('queues external catalogue opens and visibly blocks read-only context mutations', () => {
  const homeTemplate = source('src/app/components/home.component.html');
  const homeComponent = source('src/app/components/home.component.ts');
  const catalogueOpenCoordinator = source('src/app/common/catalogue-open-coordinator.ts');
  const catalogueOpenService = source('src/app/services/catalogue-open-coordinator.service.ts');
  const translations = source('i18n/en.json');

  assert.match(catalogueOpenCoordinator, /pendingRequests: CatalogueOpenRequest\[\]/);
  assert.match(catalogueOpenCoordinator, /this\.isBusy\(\)[\s\S]*this\.pendingRequests\.push\(request\)/);
  assert.match(catalogueOpenService, /send\('catalogue-open-request-consumed'\)/);
  assert.match(catalogueOpenCoordinator, /this\.markRendererStartupComplete\(\)/);
  assert.match(homeComponent, /openChoiceDialog<LegacyCatalogueOpenChoice>/);
  assert.match(homeComponent, /catalogueOpenCoordinator\.finishOpen\(\)/);
  assert.match(homeComponent, /catalogue-loaded-from-backup/);
  assert.match(homeComponent, /showCatalogueLoadedFromBackup/);
  assert.match(homeComponent, /unwindReadOnlyMutationState\(channel\)/);
  assert.match(homeComponent, /channel === 'try-to-rename-this-file'/);
  assert.match(homeComponent, /channel === 'regenerate-thumbnails'/);
  assert.match(homeComponent, /channel === 'regenerate-folder-thumbnails'/);

  const contextMenuStart = homeTemplate.indexOf('class="right-click-menu"');
  const contextMenu = homeTemplate.slice(contextMenuStart, homeTemplate.indexOf('@if (sheetOverlayShowing)', contextMenuStart));
  const disabledContextItems = contextMenu.match(/\[disabled\]="catalogueReadOnly/g) || [];
  assert.equal(disabledContextItems.length, 3);
  assert.match(homeTemplate, /beginRenameFromContextMenu\(\)/);
  assert.match(translations, /"catalogueLoadedFromBackupTitle": "Catalogue Opened from Backup"/);
});

test('removes the optional local server implementation and its user interface', () => {
  const packageJson = JSON.parse(source('package.json'));
  const mainProcess = source('main.ts');
  const homeComponent = source('src/app/components/home.component.ts');
  const statisticsComponent = source('src/app/components/statistics/statistics.component.ts');
  const statisticsTemplate = source('src/app/components/statistics/statistics.component.html');
  const removedRuntimePackages = ['an-qrcode', 'body-parser', 'express', 'ip', 'ws'];
  const removedSourcePaths = [
    'bin/hasRemoteCheck.sh',
    'node/server.ts',
    'remote/README.md',
  ];

  for (const packageName of removedRuntimePackages) {
    assert.equal(packageJson.dependencies?.[packageName], undefined);
  }
  for (const relativePath of removedSourcePaths) {
    assert.equal(existsSync(join(repositoryRoot, relativePath)), false);
  }

  assert.doesNotMatch(mainProcess, /setUpIpcForServer|node\/server/);
  assert.doesNotMatch(
    homeComponent,
    /start-server|stop-server|remote-open-video|remote-ip-address|remote-save-settings|remote-send-new-data/,
  );
  assert.doesNotMatch(
    statisticsComponent,
    /ServerDetails|startServerOnPort|selectedPort|serverRunning|serverInfo/,
  );
  assert.doesNotMatch(statisticsTemplate, /STATISTICS\.server|port-select|qrcode/);

  const removedTranslationKey = /"server(?:MoreInfo|OnPort|Or|Running|Start|Stop)?"\s*:/;
  for (const translationFile of readdirSync(join(repositoryRoot, 'i18n'))) {
    if (translationFile.endsWith('.json')) {
      assert.doesNotMatch(source(`i18n/${translationFile}`), removedTranslationKey);
    }
  }
});

test('keeps every shortcut and its modifier guidance in the review ledger', () => {
  const template = source('src/app/components/shortcuts/shortcuts.component.html');
  const component = source('src/app/components/shortcuts/shortcuts.component.ts');

  assert.match(template, /@for \(section of shortcutSections/);
  assert.match(template, /changeThisShortcut\(item\)/);
  assert.match(template, /SHORTCUTS\.hold/);
  assert.match(template, /SHORTCUTS\.andPress/);
  assert.match(template, /class="shortcut-key disabled">w/);
  assert.match(template, /class="shortcut-key disabled">q/);
  assert.match(component, /event\.preventDefault\(\)/);
  assert.match(component, /cancelShortcutChange\(\)/);
  assert.doesNotMatch(component, /\.blur\(\)/);
});

test('presents the wizard as a responsive settings-style ledger', () => {
  const template = source('src/app/components/wizard/wizard.component.html');
  const styles = source('src/app/components/wizard/wizard.component.scss');

  assert.equal((template.match(/<section class="wizard-ledger__section/g) || []).length, 2);
  assert.equal((template.match(/<article class="wizard-step-card/g) || []).length, 6);
  assert.match(template, /class="wizard-ledger__index"/);
  assert.match(template, /class="wizard-ledger__section-content/);
  assert.match(template, /type="button"[\s\S]*class="close-wizard"/);
  assert.doesNotMatch(template, /\sstyle="/);
  assert.doesNotMatch(template, /<br\s*\/?\s*>/i);

  assert.match(styles, /\.wizard-ledger__section\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*164px minmax\(0, 1fr\)/);
  assert.match(styles, /\.wizard-step-card\s*\{[^}]*background:\s*var\(--app-elevated-background\)[^}]*border:\s*1px solid var\(--app-border-subtle\)[^}]*border-radius:\s*8px/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*\.wizard-ledger__section[\s\S]*grid-template-columns:\s*1fr/);
  assert.match(styles, /@media \(max-width: 620px\)[\s\S]*\.wizard-options-grid[\s\S]*grid-template-columns:\s*1fr/);
  assert.doesNotMatch(styles, /\bfloat\s*:/);
});

test('keeps every wizard action and option wired after the ledger restyle', () => {
  const template = source('src/app/components/wizard/wizard.component.html');
  const requiredBindings = [
    /hideWizard\.emit\(\)/,
    /loadFromFile\.emit\(\)/,
    /openFromHistory\.emit\(i\)/,
    /removeHistoryItem\(\$event, i\)/,
    /clearRecentlyViewedHistory\.emit\(\)/,
    /\[\(ngModel\)\]="wizard\.futureHubName"/,
    /validateHubName\(\$event\)/,
    /selectSourceDirectory\.emit\(\)/,
    /selectOutputDirectory\.emit\(\)/,
    /setScreensPerVideo\(true\)/,
    /setScreensPerVideo\(false\)/,
    /selectNumOfScreens\(/,
    /selectScreenshotSize\(/,
    /\[\(ngModel\)\]="wizard\.extractClips"/,
    /selectNumOfClipSnippets\(/,
    /selectLengthOfClipSnippets\(/,
    /selectClipSize\(/,
    /importFresh\.emit\(\)/,
  ];

  requiredBindings.forEach((binding) => assert.match(template, binding));
  assert.equal((template.match(/type="radio"/g) || []).length, 2);
  assert.match(template, /'current-step':/);
  assert.match(template, /'fulfilled':/);
});

test('keeps wizard theme assets, readable paths, and narrow-window layout', () => {
  const template = source('src/app/components/wizard/wizard.component.html');
  const styles = source('src/app/components/wizard/wizard.component.scss');

  assert.match(template, /\[class\.wizard-dark\]="darkMode\(\)"/);
  assert.match(template, /\[src\]="darkMode\(\) \? '\.\/assets\/logo-dark\.png' : '\.\/assets\/logo-light\.png'"/);
  assert.match(styles, /\.wizard\.wizard-dark\s*\{[^}]*color-scheme:\s*dark/);
  assert.match(styles, /\.path\s*\{[^}]*overflow-wrap:\s*anywhere/);
});

test('keeps the release identity and fork attribution aligned', () => {
  const packageJson = JSON.parse(source('package.json'));
  const packageLock = JSON.parse(source('package-lock.json'));
  const builder = JSON.parse(source('electron-builder.json'));
  const globals = source('node/main-globals.ts');
  const template = source('src/app/components/settings/settings.component.html');
  const expectedAttribution = 'Theatrum Ex Machina is a personal fork of Video Hub App. '
    + 'Fork changes are made utilising LLMs. The fork is not supported or endorsed by the original developer. '
    + 'Use at your own risk.';

  assert.match(packageJson.version, /^\d+\.\d+\.\d+$/);
  assert.equal(packageLock.version, packageJson.version);
  assert.equal(packageLock.packages[''].version, packageJson.version);
  assert.equal(/version:\s*'([^']+)'/.exec(globals)?.[1], packageJson.version);
  assert.ok(template.includes(`<strong>${expectedAttribution}</strong>`));
  assert.equal(builder.linux.synopsis, 'Personal fork of Video Hub App');
  assert.ok(builder.linux.description.includes(expectedAttribution));

  for (const currentDescription of [
    packageJson.description,
    builder.linux.synopsis,
    builder.linux.description,
    template,
  ]) {
    assert.doesNotMatch(currentDescription, /unsupported personal fork/i);
    assert.doesNotMatch(currentDescription, /Video Hub App 3/);
  }
});
