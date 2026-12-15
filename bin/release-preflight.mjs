import fs from 'node:fs';
import path from 'node:path';

import { checkReleaseWorktree } from './release-worktree.mjs';

const { failures, repositoryRoot, branch, head, origin } = checkReleaseWorktree({
  expectedHead: process.argv[2],
});
const removedDemoMarkers = new Map([
  ['node/main-extract-async.ts', ['DEMO LIMIT REACHED', 'knownPathCount']],
  ['node/main-globals.ts', ['demo: false', 'demo: boolean']],
  ['src/app/components/home.component.html', ['[demo]']],
  ['src/app/components/home.component.ts', ['GLOBALS.demo', 'slice(0, 50)']],
  ['src/app/components/settings/settings.component.html', ['limited to 50 video files']],
  ['src/app/components/settings/settings.component.ts', ['readonly demo = input']],
  ['src/app/components/title-bar/title-bar.component.html', ['limited to 50 video files']],
  ['src/app/components/title-bar/title-bar.component.ts', ['readonly demo = input']],
]);

if (fs.existsSync(path.join(repositoryRoot, 'demo'))) {
  failures.push('The removed demo application directory has returned.');
}
for (const [relativePath, markers] of removedDemoMarkers) {
  const absolutePath = path.join(repositoryRoot, relativePath);
  if (!fs.existsSync(absolutePath)) {
    failures.push(`Unable to verify demo removal because '${relativePath}' is missing.`);
    continue;
  }
  const contents = fs.readFileSync(absolutePath, 'utf8');
  markers.forEach((marker) => {
    if (contents.includes(marker)) {
      failures.push(`Removed demo marker '${marker}' has returned in '${relativePath}'.`);
    }
  });
}
for (const localeFile of fs.readdirSync(path.join(repositoryRoot, 'i18n'))) {
  if (!localeFile.endsWith('.json')) {
    continue;
  }
  const translation = JSON.parse(
    fs.readFileSync(path.join(repositoryRoot, 'i18n', localeFile), 'utf8'),
  );
  if (Object.prototype.hasOwnProperty.call(translation.WIZARD || {}, 'demoVersion')) {
    failures.push(`Removed demo translation has returned in 'i18n/${localeFile}'.`);
  }
}

if (failures.length > 0) {
  console.error('Production release preflight failed:');
  failures.forEach((failure) => console.error(`- ${failure}`));
  process.exit(1);
}

console.log('Production release preflight passed.');
console.log(`Repository: ${repositoryRoot}`);
console.log(`Branch: ${branch}`);
console.log(`Commit: ${head}`);
console.log(`Origin: ${origin}`);
