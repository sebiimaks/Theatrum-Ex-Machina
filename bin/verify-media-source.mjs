import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const members = [
  'sources/ffmpeg-8.1.4.tar.xz',
  'sources/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz',
  'build-scripts/build-media-tools.sh',
  'licenses/GPL-2.0-or-later.txt',
  'licenses/FFMPEG-LICENSE.md',
  'licenses/X264-LICENSE.txt',
  'BUILD-MANIFEST.txt',
];

// Reject unexpected names, links and owner information before extraction.
// Check both listings: numeric IDs alone can hide a stored account name.
export function verifyMediaSourceArchive(archivePath, root) {
  const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC0', COPYFILE_DISABLE: '1' };
  delete env.TAR_OPTIONS;
  // On macOS the default reader hides AppleDouble files behind their data files.
  const version = spawnSync('tar', ['--version'], { encoding: 'utf8', env });
  assert.equal(version.status, 0, 'Cannot identify the system archive tool.');
  const bsd = version.stdout.startsWith('bsdtar');
  const options = bsd ? ['--options', 'tar:!mac-ext', '-tvvf'] : ['-tvf'];
  for (const flags of [[], ['--numeric-owner']]) {
    const listing = spawnSync('tar', [...flags, ...options, archivePath], {
      encoding: 'utf8', env, timeout: 30_000,
    });
    assert.ok(listing.status === 0 && !listing.stderr, 'Cannot list the corresponding-source archive.');
    const remaining = new Set(members.map(name => `${root}/${name}`));
    const lines = listing.stdout.trimEnd().split('\n');
    if (bsd) {
      assert.ok(/^Archive Format: POSIX ustar format,\s+Compression: xz$/u.test(lines.pop() ?? ''),
        'Expected a plain ustar archive without extended metadata.');
    }
    for (const line of lines) {
      // GNU tar prints owner/group. BSD tar prints link count, owner and group.
      const entry = /^-(?:rw-r--r--|rwxr-xr-x)\s+(?:0\/0|\d+\s+0\s+0)\s+\d+\s+(?:2000-01-01 00:00|Jan\s+1\s+2000)\s+(\S+)$/u.exec(line);
      assert.ok(entry && remaining.delete(entry[1]),
        'Unexpected corresponding-source member or nonstandard metadata.');
    }
    assert.equal(remaining.size, 0, 'Incomplete corresponding-source archive.');
  }
}
