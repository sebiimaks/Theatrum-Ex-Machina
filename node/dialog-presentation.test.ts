import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { test } from 'node:test';
import { join } from 'path';

const repositoryRoot = join(__dirname, '..');

function source(path: string): string {
  return readFileSync(join(repositoryRoot, path), 'utf8');
}

test('renders confirmations with the progressive Option E hierarchy', () => {
  const service = source('src/app/components/modal/modal.service.ts');
  const template = source('src/app/components/modal/modal.component.html');
  const styles = source('src/app/components/modal/modal.component.scss');

  assert.match(service, /openConfirmationDialog\(options: ConfirmationDialogOptions\)/);
  assert.match(service, /result === true/);
  assert.match(service, /width: '620px'/);
  assert.match(service, /maxWidth: 'calc\(100vw - 32px\)'/);
  assert.match(template, /class="dialog-transition"/);
  assert.match(template, /class="dialog-summary"/);
  assert.match(template, /class="dialog-supporting-text"/);
  assert.match(template, /<details class="dialog-disclosure">/);
  assert.match(template, /data\.detailsLabel \|\| \('DIALOG\.impact' \| translate\)/);
  assert.equal(service.match(/ariaDescribedBy: descriptionId/g)?.length, 3);
  const description = template.match(/^([ \t]*)<div \[id\]="data\.descriptionId" class="dialog-description">([\s\S]*?)^\1<\/div>/m)?.[2];
  assert.ok(description, 'The dialog description must have a unique ID.');
  assert.match(description, /\{\{ data\.transition\.from \}\}[\s\S]*\{\{ data\.transition\.to \}\}/);
  assert.match(description, /data\.summary[\s\S]*data\.supportingText[\s\S]*data\.details/);
  assert.doesNotMatch(template, /id="app-dialog-description"/);
  assert.match(template, /class="dialog-fact"/);
  assert.ok(
    template.indexOf('close(false)') < template.indexOf('close(true)'),
    'Cancel must remain before the confirming action in keyboard order.',
  );
  assert.match(styles, /\.dialog-content[\s\S]*overflow: auto;/);
  assert.match(styles, /\.dialog-actions[\s\S]*border-top:/);
  assert.match(styles, /\.dialog-shell-destructive/);
});

test('renders typed choice dialogs with a distinct cancellation result', () => {
  const service = source('src/app/components/modal/modal.service.ts');
  const component = source('src/app/components/modal/modal.component.ts');
  const template = source('src/app/components/modal/modal.component.html');
  const styles = source('src/app/components/modal/modal.component.scss');

  assert.match(service, /interface DialogChoice<T extends string = string>/);
  assert.match(service, /interface ChoiceDialogOptions<T extends string = string>/);
  assert.match(service, /openChoiceDialog<T extends string>\(options: ChoiceDialogOptions<T>\)/);
  assert.match(service, /map\(\(result: unknown\): T \| undefined/);
  assert.match(service, /options\.choices\.some\(\(choice\) => choice\.id === result\)/);
  assert.match(service, /panelClass: \['app-modal-panel', 'app-choice-dialog'\]/);
  assert.match(component, /close\(result: boolean \| string \| undefined\)/);
  assert.match(template, /data\.kind === 'choice'/);
  assert.match(template, /class="dialog-choice-list"/);
  assert.match(template, /class="dialog-choice-description"/);
  const choiceId = "data.descriptionId + '-choice-' + $index";
  assert.ok(template.includes(`<span [id]="${choiceId}">{{ choice.description }}</span>`));
  const choiceAction = template.match(/<button\s+\(click\)="close\(choice\.id\)"[^>]*>/)?.[0];
  assert.ok(choiceAction?.includes(`[attr.aria-describedby]="${choiceId}"`));
  assert.match(template, /\(click\)="close\(undefined\)"/);
  assert.match(template, /\(click\)="close\(choice\.id\)"/);
  assert.match(template, /\[class\.dialog-button-confirm\]="choice\.primary"/);
  assert.ok(
    template.indexOf('close(undefined)') < template.indexOf('close(choice.id)'),
    'Cancel must remain before every choice action in keyboard order.',
  );
  assert.match(styles, /\.dialog-choice-list\s*\{[^}]*flex-shrink: 0;/);
  assert.match(styles, /\.dialog-choice-description-primary/);
  assert.match(styles, /\.dialog-choice-actions[\s\S]*flex-wrap: wrap;/);
});

test('uses structured data for every renderer confirmation family', () => {
  const catalogueEditor = source('src/app/components/catalogue-editor/catalogue-editor.component.ts');
  const home = source('src/app/components/home.component.ts');
  const tagTray = source('src/app/components/tag-tray/tag-tray.component.ts');
  const combined = `${catalogueEditor}\n${home}\n${tagTray}`;
  const structuredCalls = combined.match(/openConfirmationDialog\(\{/g) || [];

  assert.equal(structuredCalls.length, 9);
  assert.match(catalogueEditor, /DIALOG\.importSkipped/);
  assert.match(catalogueEditor, /DIALOG\.outsideScope/);
  assert.match(catalogueEditor, /DIALOG\.newValue[\s\S]*transition: \{[\s\S]*toLabel: valueCaption/);
  assert.match(home, /DIALOG\.eligible/);
  assert.match(home, /tone: dangerously \? 'destructive' : 'warning'/);
  assert.match(home, /DIALOG\.removedMetadata/);
  assert.match(home, /exportVha2CompatibilityWarning/);
  assert.match(home, /exportVha2ConfirmTitle/);
  assert.match(home, /currentPlan\.nextElements\.forEach\([\s\S]*element\.index = index/);
  assert.match(home, /ipcRenderer\.invoke\([\s\S]*update-source-folder-ignored-subdirectories/);
  assert.match(tagTray, /DIALOG\.duplicates/);
  assert.match(tagTray, /DIALOG\.unavailable/);
  assert.match(tagTray, /transition: \{[\s\S]*from: plan\.sourcePath[\s\S]*to: plan\.destinationPath/);
});

test('keeps startup and shutdown confirmations native', () => {
  const main = source('main.ts');
  const mainIpc = source('node/main-ipc.ts');

  assert.match(main, /title: systemMessages\.recoverTitle/);
  assert.match(main, /buttons: \[systemMessages\.recoverAction, systemMessages\.cancel\]/);
  assert.match(main, /intent === 'read-only' && openResult\.opened && openResult\.loadedFromBackup/);
  assert.match(main, /message: systemMessages\.recoveredSummary/);
  assert.match(mainIpc, /title: systemMessages\.cancelQuestion/);
  assert.match(mainIpc, /dialog\.showMessageBox/);
  assert.match(mainIpc, /buttons: \[systemMessages\.keepWorking, systemMessages\.quitUnsaved\],\s*cancelId: 0,\s*defaultId: 0/);
  assert.match(mainIpc, /if \(result\.response === 1\) \{\s*closeWindow\(\);/);
});
