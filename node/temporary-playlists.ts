import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';

const writeFile = promisify(fs.writeFile);
const playerGraceMs = 60_000;
const playlistName = 'playlist.pls';
const maxDeferredPlaylists = 128;

interface Playlist {
  directory: string;
  parent: fs.Stats;
  folder: fs.Stats;
  file?: fs.Stats;
  timer?: NodeJS.Timeout;
}

function owned(stats: fs.Stats, forbiddenMode: number): boolean {
  return !process.getuid || (stats.uid === process.getuid() && (stats.mode & forbiddenMode) === 0);
}

function supportDirectory(settingsPath: string): fs.Stats {
  if (!path.isAbsolute(settingsPath)) { throw new Error('Invalid playlist location.'); }
  const stats = fs.lstatSync(settingsPath);
  if (!stats.isDirectory() || !owned(stats, 0o022)) {
    throw new Error('Unsafe playlist location.');
  }
  return stats;
}

function sameObject(before: fs.Stats, after: fs.Stats): boolean {
  // On some filesystems birthtime mirrors ctime and changes with each write.
  return before.dev === after.dev && before.ino === after.ino;
}

function sameFolder(item: Playlist): boolean {
  const current = fs.lstatSync(item.directory);
  return current.isDirectory() && owned(current, 0o077) && sameObject(item.folder, current)
    && sameObject(item.parent, supportDirectory(path.dirname(item.directory)));
}

function sameFile(before: fs.Stats, current: fs.Stats): boolean {
  return current.isFile() && current.nlink === 1 && owned(current, 0o077) && sameObject(before, current);
}

function unchanged(before: fs.Stats, current: fs.Stats): boolean {
  return before.ctimeMs === current.ctimeMs && before.mtimeMs === current.mtimeMs && before.size === current.size;
}

/** Check the original identities again. Never remove a directory recursively. */
function removePlaylist(item: Playlist, recovered = false): void {
  try {
    if (!sameFolder(item)) { return; }
    if (item.file) {
      const filePath = path.join(item.directory, playlistName);
      const current = fs.lstatSync(filePath);
      if (!sameFile(item.file, current)) { return; }
      if ((item.timer || recovered) && !unchanged(item.file, current)) { return; }
      if (recovered && !unchanged(item.folder, fs.lstatSync(item.directory))) { return; }
      if (!sameFolder(item)) { return; }
      fs.unlinkSync(filePath);
    }
    if (sameFolder(item)) { fs.rmdirSync(item.directory); }
  } catch {
    // An open player, filesystem error or unrelated sibling can prevent removal.
    // Old playlists are checked again on startup. Do not log paths or titles.
  }
}

/** Older builds left no ownership marker. Require the exact layout and a matching PLS header. */
function inspectPlaylist(item: Playlist): Playlist | undefined {
  if (!sameFolder(item)) { return; }
  const entries = fs.opendirSync(item.directory, { bufferSize: 2 });
  try {
    if (entries.readSync()?.name !== playlistName || entries.readSync() !== null) { return; }
  } finally {
    entries.closeSync();
  }
  const filePath = path.join(item.directory, playlistName);
  const file = fs.lstatSync(filePath);
  if (!file.isFile() || file.nlink !== 1 || !owned(file, 0o077)) { return; }

  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    if (!sameFile(file, fs.fstatSync(fd))) { return; }
    const header = Buffer.alloc(64);
    const length = fs.readSync(fd, header, 0, header.length, 0);
    const match = /^\[playlist\]\nNumberOfEntries=[1-9]\d*\nFile1=([^\n]+)/.exec(header.toString('utf8', 0, length));
    if (!match || !path.isAbsolute(match[1])) { return; }
    return { ...item, file };
  } finally {
    fs.closeSync(fd);
  }
}

export class TemporaryPlaylists {
  private readonly active = new Map<string, Playlist>();
  private closing = false;
  private deferred?: NodeJS.Timeout;

  /** Reserve and track the file before the first await, including during the write. */
  async create(settingsPath: string, contents: string): Promise<{ filePath: string; remove: () => void }> {
    if (this.closing) { throw new Error('The application is closing.'); }
    const parent = supportDirectory(settingsPath);
    const directory = fs.mkdtempSync(path.join(settingsPath, 'playlist-'));
    const item: Playlist = { directory, parent, folder: fs.lstatSync(directory) };
    const filePath = path.join(directory, playlistName);
    this.active.set(directory, item);
    const remove = (): void => {
      if (this.active.get(directory) !== item) { return; }
      this.active.delete(directory);
      clearTimeout(item.timer);
      removePlaylist(item);
    };
    try {
      if (!sameFolder(item)) { throw new Error('Unsafe playlist directory.'); }
      const fd = fs.openSync(filePath, 'wx', 0o600);
      try {
        item.file = fs.fstatSync(fd);
        if (!sameFile(item.file, fs.lstatSync(filePath))) { throw new Error('Unsafe playlist file.'); }
        await writeFile(fd, contents);
      } finally {
        fs.closeSync(fd);
      }
      if (this.closing || !sameFolder(item)) { throw new Error('The playlist is no longer available.'); }
      // Some filesystems finalise timestamps only when the writer closes.
      // Check identity against the open descriptor before recording those times.
      const closed = fs.lstatSync(filePath);
      if (!sameFile(item.file, closed)) { throw new Error('The playlist is no longer available.'); }
      item.file = closed;
      item.timer = setTimeout(remove, playerGraceMs);
      item.timer.unref();
      return { filePath, remove };
    } catch (error) {
      remove();
      throw error;
    }
  }

  /** Only the primary instance scans its own settings directory, never media or legacy folders. */
  async cleanupStale(settingsPath: string): Promise<void> {
    try {
      const parent = supportDirectory(settingsPath);
      const cutoff = Date.now() - playerGraceMs;
      const recent: Playlist[] = [];
      const entries = await fs.promises.opendir(settingsPath);
      for await (const entry of entries) {
        if (this.closing) { break; }
        if (!entry.isDirectory() || !/^playlist-[A-Za-z0-9]{6}$/.test(entry.name)) { continue; }
        const directory = path.join(settingsPath, entry.name);
        if (this.active.has(directory)) { continue; }
        try {
          const item = inspectPlaylist({ directory, parent, folder: fs.lstatSync(directory) });
          if (!item) { continue; }
          if (Math.max(item.folder.mtimeMs, item.file.mtimeMs) <= cutoff) {
            removePlaylist(item, true);
          } else if (recent.length < maxDeferredPlaylists) {
            recent.push(item);
          }
        } catch {
          // Ignore inaccessible or changing candidates without exposing any filenames.
        }
      }
      // A crash and quick restart can overlap a player's handoff. Only retry
      // these specific, unchanged files once, without rescanning or delaying quit.
      if (recent.length && !this.closing && !this.deferred) {
        this.deferred = setTimeout(() => {
          this.deferred = undefined;
          const retryCutoff = Date.now() - playerGraceMs;
          for (const item of recent) {
            if (!this.active.has(item.directory) && Math.max(item.folder.mtimeMs, item.file.mtimeMs) <= retryCutoff) {
              removePlaylist(item, true);
            }
          }
        }, playerGraceMs);
        this.deferred.unref();
      }
    } catch {
      // Startup does not depend on successful recovery.
    }
  }

  cleanupOnExit(): void {
    this.closing = true;
    clearTimeout(this.deferred);
    for (const item of this.active.values()) {
      clearTimeout(item.timer);
      removePlaylist(item);
    }
    this.active.clear();
  }
}

export const temporaryPlaylists = new TemporaryPlaylists();
