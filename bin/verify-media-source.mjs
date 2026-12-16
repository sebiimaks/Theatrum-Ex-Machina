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

// GNU tar's listing hides extended headers. Inspect the uncompressed blocks
// as well as the listing. The pinned inputs currently total about 13 MB.
function checkGnuHeaders(archivePath, env) {
  const result = spawnSync('xz', ['-dc', '--', archivePath], {
    env, maxBuffer: 32 * 1024 * 1024, timeout: 30_000,
  });
  assert.ok(result.status === 0 && !result.stderr.length, 'Cannot read corresponding-source headers.');
  const bytes = result.stdout;
  const timestamp = Date.UTC(2000, 0, 1) / 1000;
  let offset = 0;
  for (let index = 0; index < members.length; index++) {
    const header = bytes.subarray(offset, offset + 512);
    const size = header.toString('latin1', 124, 136).replace(/[\0 ]+$/u, '');
    assert.ok(header.length === 512 && header[156] === 0x30
      && header.toString('latin1', 257, 263) === 'ustar\0'
      && header.toString('latin1', 263, 265) === '00'
      && header.toString('latin1', 136, 147) === timestamp.toString(8).padStart(11, '0')
      && header.subarray(265, 329).every(byte => byte === 0)
      && /^[0-7]+$/u.test(size), 'Unexpected corresponding-source member or nonstandard metadata.');
    offset += 512 + Math.ceil(Number.parseInt(size, 8) / 512) * 512;
  }
  assert.ok(bytes.length >= offset + 1024 && bytes.subarray(offset).every(byte => byte === 0),
    'Unexpected corresponding-source member or nonstandard metadata.');
}

// Reject unexpected names, links and owner information before extraction.
// Check both listings: numeric IDs alone can hide a stored account name.
export function verifyMediaSourceArchive(archivePath, root) {
  const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC0', COPYFILE_DISABLE: '1' };
  delete env.TAR_OPTIONS;
  // On macOS the default reader hides AppleDouble files behind their data files.
  const version = spawnSync('tar', ['--version'], { encoding: 'utf8', env });
  assert.equal(version.status, 0, 'Cannot identify the system archive tool.');
  const bsd = version.stdout.startsWith('bsdtar');
  if (!bsd) checkGnuHeaders(archivePath, env);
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
      assert.ok(entry && remaining.delete(entry[1])
        && line.startsWith(entry[1] === `${root}/build-scripts/build-media-tools.sh` ? '-rwxr-xr-x ' : '-rw-r--r-- '),
        'Unexpected corresponding-source member or nonstandard metadata.');
    }
    assert.equal(remaining.size, 0, 'Incomplete corresponding-source archive.');
  }
}
