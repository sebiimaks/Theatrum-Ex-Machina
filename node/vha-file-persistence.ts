import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import * as fs from 'fs';
import * as path from 'path';

import type { CatalogueAccessMode } from '../interfaces/catalogue-session';
import type { FinalObject } from '../interfaces/final-object.interface';
import { isSafeCatalogueHubName } from '../interfaces/catalogue-file';
import { normalizeIgnoredSubdirectories } from '../interfaces/source-folder-path';
import {
  imageLocationKey,
  normalizeImageLocation,
} from '../interfaces/media-locations';

export interface VhaFileReadResult {
  backupError?: Error;
  backupRaw?: string;
  recoveryFiles?: { primary?: fs.Stats; primaryDigest?: string; backup: fs.Stats };
  finalObject?: FinalObject;
  primaryError?: Error;
  raw?: string;
  source: 'backup' | 'invalid' | 'primary' | 'unreadable';
}

export interface VhaFileRecoveryResult {
  corruptPath?: string;
  finalObject: FinalObject;
}

export class CatalogueRecoveryChangedError extends Error {
  constructor(readonly corruptPath?: string) {
    super('The catalogue or its backup changed. Reopen the catalogue to review the current files.');
  }
}

interface VhaFileCandidate {
  stats?: fs.Stats;
  error?: Error;
  failure?: 'invalid' | 'missing' | 'unreadable';
  finalObject?: FinalObject;
  raw?: string;
}

const writeQueues = new Map<string, Promise<unknown>>();
const CATALOGUE_FILE_MAX_MIB = 256;
export const CATALOGUE_FILE_MAX_BYTES = CATALOGUE_FILE_MAX_MIB * 1024 * 1024;
const CATALOGUE_SOURCE_MAX_COUNT = 4096;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function catalogueSizeError(bytes: number): Error {
  return new Error(
    `The catalogue is ${bytes.toLocaleString('en-US')} bytes, above the ${CATALOGUE_FILE_MAX_MIB} MiB safety limit. Reduce the catalogue size before saving.`,
  );
}

/**
 * Parse and minimally validate a catalogue.
 * Version 2 catalogues legitimately use `inputDir` until upgraded after loading.
 */
export function parseVhaJson(raw: string | Buffer): FinalObject {
  // The writers call this before rotating a backup or creating a destination.
  // Count the on-disk UTF-8 bytes, including a possible byte order mark.
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes > CATALOGUE_FILE_MAX_BYTES) { throw catalogueSizeError(bytes); }
  const json = raw.toString().replace(/^\uFEFF/, '');
  const parsed: unknown = JSON.parse(json);

  if (!isObject(parsed)) {
    throw new Error('The catalogue root must be a JSON object.');
  }
  if (!isSafeCatalogueHubName(parsed.hubName)) {
    throw new Error('The catalogue does not contain a valid hub name.');
  }
  if (!Array.isArray(parsed.images)) {
    throw new Error('The catalogue does not contain a valid images list.');
  }
  if (
    parsed.tagDefinitions !== undefined
    && (
      !Array.isArray(parsed.tagDefinitions)
      || parsed.tagDefinitions.some((definition: unknown) => (
        typeof definition !== 'string' || !definition
      ))
    )
  ) {
    throw new Error('The catalogue contains invalid tag definitions.');
  }
  parsed.images.forEach((image: unknown) => {
    if (isObject(image) && image.missing !== undefined && typeof image.missing !== 'boolean') {
      throw new Error('The catalogue contains an invalid missing-file state.');
    }
    if (!isObject(image) || image.locations === undefined) {
      return;
    }
    try {
      if (!Array.isArray(image.locations) || image.locations.length === 0) {
        throw new Error('The authoritative media locations are empty or invalid.');
      }
      const locations = image.locations.map(location => normalizeImageLocation(location));
      const locationKeys = locations.map(location => imageLocationKey(location));
      if (new Set(locationKeys).size !== locationKeys.length) {
        throw new Error('The authoritative media locations contain duplicates.');
      }
      const legacyMirror = normalizeImageLocation({
        fileName: image.fileName,
        inputSource: image.inputSource,
        partialPath: image.partialPath,
      });
      if (locationKeys[0] !== imageLocationKey(legacyMirror)) {
        throw new Error('The preferred media location mirror is inconsistent.');
      }
      const allLocationsMissing = locations.every(location => location.missing === true);
      if ((image.missing === true) !== allLocationsMissing) {
        throw new Error('The aggregate media availability state is inconsistent.');
      }
    } catch {
      throw new Error('The catalogue contains invalid media locations.');
    }
  });
  if (!isObject(parsed.screenshotSettings)) {
    throw new Error('The catalogue does not contain valid screenshot settings.');
  }

  const hasCurrentInputDirectories = isObject(parsed.inputDirs);
  const hasLegacyInputDirectory = parsed.version === 2 && typeof parsed.inputDir === 'string';
  if (!hasCurrentInputDirectories && !hasLegacyInputDirectory) {
    throw new Error('The catalogue does not contain valid video folder information.');
  }

  if (hasCurrentInputDirectories) {
    const configuredSourceKeys = Object.keys(parsed.inputDirs);
    if (configuredSourceKeys.length > CATALOGUE_SOURCE_MAX_COUNT) {
      throw new Error('The catalogue contains too many video folder entries.');
    }
    configuredSourceKeys.forEach((sourceKey: string) => {
      if (!/^(0|[1-9]\d*)$/.test(sourceKey) || !Number.isSafeInteger(Number(sourceKey))) {
        throw new Error('The catalogue contains an invalid video folder key.');
      }
    });
    Object.values(parsed.inputDirs).forEach((inputDirectory: unknown) => {
      if (
        !isObject(inputDirectory)
        || typeof inputDirectory.path !== 'string'
        || inputDirectory.path.length === 0
        || inputDirectory.path.includes('\0')
      ) {
        throw new Error('The catalogue contains an invalid video folder entry.');
      }
      if (inputDirectory.watch !== undefined && typeof inputDirectory.watch !== 'boolean') {
        throw new Error('The catalogue contains an invalid folder watch setting.');
      }
      if (inputDirectory.ignoredSubdirectories !== undefined) {
        try {
          inputDirectory.ignoredSubdirectories = normalizeIgnoredSubdirectories(
            inputDirectory.ignoredSubdirectories,
          );
        } catch {
          throw new Error('The catalogue contains invalid ignored subdirectories.');
        }
      }
    });
    const configuredSourceKeySet = new Set(configuredSourceKeys);
    parsed.images.forEach((image: unknown) => {
      if (!isObject(image)) {
        throw new Error('The catalogue contains an invalid image entry.');
      }
      try {
        if (image.locations === undefined) {
          const legacySourceIndex = Number(image.inputSource);
          if (
            !Number.isSafeInteger(legacySourceIndex)
            || legacySourceIndex < 0
            || !configuredSourceKeySet.has(String(legacySourceIndex))
          ) {
            throw new Error('The legacy media source is not configured.');
          }
          return;
        }
        const locations = image.locations as unknown[];
        locations.forEach((location: unknown) => {
          const normalizedLocation = normalizeImageLocation(location);
          if (!configuredSourceKeySet.has(String(normalizedLocation.inputSource))) {
            throw new Error('The media location source is not configured.');
          }
        });
      } catch {
        throw new Error('The catalogue contains invalid media locations.');
      }
    });
  }

  return parsed as unknown as FinalObject;
}

async function readCandidate(filePath: string, accessMode: CatalogueAccessMode = 'read-write'): Promise<VhaFileCandidate> {
  let raw: string;
  let stats: fs.Stats;
  try {
    // Only legacy readers may follow links. A writable recovery must review
    // the same regular files that the pre-publication checks will accept.
    stats = accessMode === 'read-only' ? await fs.promises.stat(filePath) : await fs.promises.lstat(filePath);
    if (stats.isSymbolicLink()) {
      return {
        error: new Error('Catalogue recovery requires a regular file instead of a symbolic link.'),
        failure: 'unreadable',
      };
    }
    if (!stats.isFile()) {
      return {
        error: new Error('The catalogue path is not a file.'),
        failure: 'unreadable',
      };
    }
    if (stats.size > CATALOGUE_FILE_MAX_BYTES) {
      return {
        stats,
        error: catalogueSizeError(stats.size),
        failure: 'invalid',
      };
    }
  } catch (error) {
    const fileError = error as NodeJS.ErrnoException;
    return {
      error: asError(error),
      failure: fileError.code === 'ENOENT' ? 'missing' : 'unreadable',
    };
  }
  try {
    // parseVhaJson checks the actual byte count again if the file grew during the read.
    raw = await fs.promises.readFile(filePath, 'utf8');
  } catch (error) {
    const fileError = error as NodeJS.ErrnoException;
    return {
      error: asError(error),
      failure: fileError.code === 'ENOENT' ? 'missing' : 'unreadable',
    };
  }

  try {
    return {
      finalObject: parseVhaJson(raw),
      stats,
      raw,
    };
  } catch (error) {
    return {
      error: asError(error),
      failure: 'invalid',
      stats,
      raw,
    };
  }
}

/**
 * Read the primary catalogue and, only if it is invalid, inspect its backup.
 * This function never modifies either file.
 */
export async function readVhaFileWithBackup(
  pathToTheFile: string,
  accessMode: CatalogueAccessMode = 'read-write',
): Promise<VhaFileReadResult> {
  const primary = await readCandidate(pathToTheFile, accessMode);
  if (primary.finalObject) {
    return {
      finalObject: primary.finalObject,
      raw: primary.raw,
      source: 'primary',
    };
  }

  if (primary.failure === 'unreadable') {
    return {
      primaryError: primary.error,
      source: 'unreadable',
    };
  }

  const backup = await readCandidate(pathToTheFile + '.bak', accessMode);
  if (backup.finalObject) {
    return {
      backupRaw: backup.raw,
      recoveryFiles: accessMode === 'read-only' ? undefined : {
        primary: primary.stats,
        // Don't retain the full damaged document while the prompt is open.
        primaryDigest: primary.raw === undefined ? undefined : createHash('sha256').update(primary.raw).digest('hex'),
        backup: backup.stats,
      },
      finalObject: backup.finalObject,
      primaryError: primary.error,
      raw: backup.raw,
      source: 'backup',
    };
  }

  return {
    backupError: backup.error,
    primaryError: primary.error,
    source: 'invalid',
  };
}

function createTemporaryPath(targetPath: string, label: string): string {
  return `${targetPath}.${label}-${randomUUID()}`;
}

async function removeTemporaryFile(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    const fileError = error as NodeJS.ErrnoException;
    if (fileError.code !== 'ENOENT') {
      console.warn('Unable to remove a temporary JSON file.');
    }
  }
}

// Keep every staged file private, including a failed replacement retained for
// manual recovery. An existing owner-read-only file must stay read-only.
async function replacementPermissions(targetPath: string): Promise<fs.Stats | undefined> {
  if (process.platform === 'win32') { return undefined; }
  try {
    const target = await fs.promises.lstat(targetPath);
    return target.isFile() ? target : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
    return undefined;
  }
}

// All callers have already validated the input. Check for exactly that JSON
// through the same descriptor, even when the final permissions prevent a
// second open. Decode incrementally to avoid parsing a second full catalogue.
async function verifyJsonWrite(handle: fs.promises.FileHandle, contents: string): Promise<void> {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, contents.length || 1));
  let offset = 0;
  let matched = 0;
  while (true) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const text = decoder.decode(buffer.subarray(0, bytesRead), { stream: bytesRead > 0 });
    if (!contents.startsWith(text, matched)) { break; }
    matched += text.length;
    if (!bytesRead) {
      if (matched === contents.length) { return; }
      break;
    }
    offset += bytesRead;
  }
  throw new Error('The completed file did not match the data to save.');
}

async function stageJson(
  filePath: string,
  contents: string,
  mode = 0o600,
): Promise<fs.promises.FileHandle> {
  // An exclusive open failure must never trigger cleanup of someone else's file.
  const handle = await fs.promises.open(filePath, 'wx+', mode);
  try {
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await verifyJsonWrite(handle, contents);
    return handle;
  } catch (error) {
    // On volumes without hard links this may be the public destination.
    // Keep the descriptor open while checking that we still own its name.
    const owned = await handle.stat({ bigint: true }).catch(() => undefined);
    const current = await fs.promises.lstat(filePath, { bigint: true }).catch(() => undefined);
    if (owned && owned.ino !== 0n && current?.isFile() && current.dev === owned.dev && current.ino === owned.ino) {
      await removeTemporaryFile(filePath);
    }
    await handle.close().catch(() => undefined);
    throw error;
  }
}

async function restoreCatalogueSharing(handle: fs.promises.FileHandle, previous: fs.Stats): Promise<void> {
  // Only restore a primary catalogue's existing read/write sharing after
  // publication, through our own descriptor. A different group could grant
  // access to different people. Backups and recovered copies stay private.
  try {
    const current = await handle.stat();
    if (previous.uid === current.uid && previous.gid === current.gid) {
      await handle.chmod(previous.mode & 0o666);
      await handle.sync();
    }
  } catch {
    // Publication succeeded. Do not report a failed write after the commit.
    console.warn('The catalogue was saved, but its previous sharing permissions could not be restored.');
  }
}

async function closePublishedFile(handle: fs.promises.FileHandle): Promise<void> {
  await handle.close().catch(() => console.warn('Could not close a synced JSON file.'));
}

async function syncParentDirectory(filePath: string): Promise<void> {
  if (process.platform === 'win32') {
    return;
  }

  let directoryHandle: fs.promises.FileHandle | undefined;
  try {
    directoryHandle = await fs.promises.open(path.dirname(filePath), 'r');
    await directoryHandle.sync();
  } catch {
    console.warn('Unable to sync parent directory after replacing JSON file.');
  } finally {
    if (directoryHandle) {
      try {
        await directoryHandle.close();
      } catch {
        console.warn('Unable to close parent directory after syncing JSON file.');
      }
    }
  }
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function renameWithRetry(
  sourcePath: string,
  targetPath: string,
  beforeRename?: () => Promise<void>,
): Promise<void> {
  const retryDelays = [0, 30, 90, 180];

  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    if (retryDelays[attempt] > 0) {
      await delay(retryDelays[attempt]);
    }

    if (beforeRename) { await beforeRename(); }
    try {
      await fs.promises.rename(sourcePath, targetPath);
      return;
    } catch (error) {
      const fileError = error as NodeJS.ErrnoException;
      const isTransient = ['EACCES', 'EBUSY', 'EPERM'].includes(fileError.code);
      if (!isTransient || attempt === retryDelays.length - 1) {
        throw error;
      }
    }
  }
}

async function preserveFailedReplacement(temporaryPath: string, targetPath: string): Promise<string> {
  const failedPath = createTemporaryPath(targetPath, 'failed');
  try {
    await fs.promises.rename(temporaryPath, failedPath);
    return failedPath;
  } catch {
    return temporaryPath;
  }
}

async function replaceWithValidatedJson(
  targetPath: string,
  contents: string,
  preserveSharing = false,
  beforeRename?: () => Promise<void>,
): Promise<void> {
  const previous = await replacementPermissions(targetPath);
  const temporaryPath = createTemporaryPath(targetPath, 'tmp');

  const handle = await stageJson(temporaryPath, contents, previous ? previous.mode & 0o600 : 0o600);
  const shared = preserveSharing && previous && (previous.mode & 0o066) ? previous : undefined;
  try {
    // Close before rename on Windows and on volumes that restrict open-file
    // renames, unless we need this exact descriptor to restore POSIX sharing.
    if (!shared) { await handle.close(); }
    await renameWithRetry(temporaryPath, targetPath, beforeRename);
    if (shared) { await restoreCatalogueSharing(handle, shared); }
    await syncParentDirectory(targetPath);
  } catch (error) {
    if (error instanceof CatalogueRecoveryChangedError) {
      await removeTemporaryFile(temporaryPath);
      throw error;
    }
    try {
      const targetContents = await fs.promises.readFile(targetPath, 'utf8');
      if (targetContents === contents) {
        await removeTemporaryFile(temporaryPath);
        return;
      }
    } catch {
      // The target is absent, unreadable, invalid, or does not contain this completed write.
    }

    const preservedPath = await preserveFailedReplacement(temporaryPath, targetPath);
    const renameError = asError(error);
    throw new Error(`${renameError.message} The completed data was preserved at ${preservedPath}`);
  } finally {
    if (shared) { await closePublishedFile(handle); }
  }
}

function enqueueWrite<T>(targetPath: string, operation: () => Promise<T>): Promise<T> {
  const queueKey = path.resolve(targetPath);
  const previousWrite = writeQueues.get(queueKey) || Promise.resolve();
  const nextWrite = previousWrite.catch(() => undefined).then(operation);
  writeQueues.set(queueKey, nextWrite);

  const clearCompletedWrite = () => {
    if (writeQueues.get(queueKey) === nextWrite) {
      writeQueues.delete(queueKey);
    }
  };
  nextWrite.then(clearCompletedWrite, clearCompletedWrite);

  return nextWrite;
}

async function updateBackupFromValidPrimary(pathToTheFile: string): Promise<void> {
  const current = await readCandidate(pathToTheFile);
  if (current.failure === 'missing') {
    return;
  }
  if (!current.finalObject || current.raw === undefined) {
    throw current.error || new Error('The existing catalogue could not be validated and was not overwritten.');
  }

  await replaceWithValidatedJson(pathToTheFile + '.bak', current.raw);
}

/**
 * Queue catalogue writes by path, validate a completed same-directory temporary
 * file, preserve the current valid catalogue as a backup, then atomically replace it.
 */
export function writeVhaJsonAtomically(pathToTheFile: string, json: string): Promise<void> {
  return enqueueWrite(pathToTheFile, async () => {
    parseVhaJson(json);
    await updateBackupFromValidPrimary(pathToTheFile);
    await replaceWithValidatedJson(pathToTheFile, json, true);
  });
}

/**
 * Publish a complete, validated catalogue at a path that must not already exist.
 * A same-directory temporary file is fully written and synced before an atomic
 * hard-link creates the destination directory entry. Network filesystems that
 * reject hard links use an exclusive, synced copy instead. Both paths protect
 * an existing file from replacement and never create or change a backup.
 */
export function writeVhaJsonExclusively(pathToTheFile: string, json: string): Promise<void> {
  return enqueueWrite(pathToTheFile, async () => {
    parseVhaJson(json);
    await publishExclusiveCatalogue(pathToTheFile, json);
  });
}

// The caller owns the path's write queue. Recovery must not enqueue a second
// write behind itself, or overwrite a primary that appeared during staging.
async function publishExclusiveCatalogue(
  pathToTheFile: string,
  json: string,
  beforePublish?: () => Promise<void>,
): Promise<void> {
  const temporaryPath = createTemporaryPath(pathToTheFile, 'tmp');

  const staged = await stageJson(temporaryPath, json);
  try {
    await staged.close();
    if (beforePublish) { await beforePublish(); }
    try {
      await fs.promises.link(temporaryPath, pathToTheFile);
    } catch (error) {
      const linkError = error as NodeJS.ErrnoException;
      if (linkError.code === 'EEXIST') {
        throw error;
      }
      if (!['EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'EXDEV', 'EINVAL'].includes(linkError.code || '')) {
        throw error;
      }

      // A network volume may reject hard links. Publish exclusively there
      // too, with the same private creation mode and read-back checks.
      if (beforePublish) { await beforePublish(); }
      const fallback = await stageJson(pathToTheFile, json);
      await closePublishedFile(fallback);
    }
    await syncParentDirectory(pathToTheFile);
  } catch (error) {
    const fileError = error as NodeJS.ErrnoException;
    if (error instanceof CatalogueRecoveryChangedError || fileError.code === 'EEXIST') {
      throw error;
    }
    try {
      const destinationContents = await fs.promises.readFile(pathToTheFile, 'utf8');
      if (destinationContents !== json) {
        throw error;
      }
      parseVhaJson(destinationContents);
    } catch {
      throw error;
    }
  } finally {
    await removeTemporaryFile(temporaryPath);
  }
}

/** Atomically replace a general JSON file without applying catalogue validation. */
export function writeJsonAtomically(pathToTheFile: string, json: string): Promise<void> {
  return enqueueWrite(pathToTheFile, async () => {
    JSON.parse(json);
    await replaceWithValidatedJson(pathToTheFile, json);
  });
}

function createCorruptCopyPath(pathToTheFile: string): string {
  return createTemporaryPath(pathToTheFile, 'corrupt');
}

async function checkRecoveryFile(file: string, reviewed?: fs.Stats): Promise<void> {
  const current = await fs.promises.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') { throw error; }
    return undefined;
  });
  if (!reviewed && !current) { return; }
  if (!reviewed || !current?.isFile() || current.dev !== reviewed.dev || current.ino !== reviewed.ino
    || current.size !== reviewed.size || current.mtimeMs !== reviewed.mtimeMs || current.ctimeMs !== reviewed.ctimeMs) {
    throw new CatalogueRecoveryChangedError();
  }
}

/**
 * Recovery consent applies only to the files inspected before showing the
 * prompt. Check inside the write queue and again after copying and staging,
 * including on each retry when a shared file was busy.
 */
export function recoverVhaFileFromBackup(
  pathToTheFile: string,
  review: VhaFileReadResult,
): Promise<VhaFileRecoveryResult> {
  return enqueueWrite(pathToTheFile, async (): Promise<VhaFileRecoveryResult> => {
    if (review.source !== 'backup' || !review.recoveryFiles) {
      throw review.backupError || new CatalogueRecoveryChangedError();
    }
    const { primary, backup } = review.recoveryFiles;
    const checkFiles = async () => {
      await checkRecoveryFile(pathToTheFile + '.bak', backup);
      await checkRecoveryFile(pathToTheFile, primary);
    };
    await checkFiles();
    // Re-read the contents too. Some shares have coarse timestamp resolution.
    const current = await readVhaFileWithBackup(pathToTheFile);
    if (current.source !== 'backup' || current.backupRaw !== review.backupRaw
      || current.recoveryFiles?.primaryDigest !== review.recoveryFiles.primaryDigest) {
      throw new CatalogueRecoveryChangedError();
    }

    if (!primary) {
      try {
        await publishExclusiveCatalogue(pathToTheFile, current.backupRaw, checkFiles);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') { throw new CatalogueRecoveryChangedError(); }
        throw error;
      }
      return { finalObject: current.finalObject };
    }

    let corruptPath: string | undefined;
    if (primary.size > 0) {
      corruptPath = createCorruptCopyPath(pathToTheFile);
      // Damaged input may be larger than the safety limit. Stream it exactly
      // as found, without copying wider permissions or loading it into memory.
      await pipeline(
        fs.createReadStream(pathToTheFile),
        fs.createWriteStream(corruptPath, { flags: 'wx', mode: primary.mode & 0o600, flush: true }),
      );
    }

    try {
      await replaceWithValidatedJson(pathToTheFile, current.backupRaw, false, checkFiles);
    } catch (error) {
      if (error instanceof CatalogueRecoveryChangedError) { throw new CatalogueRecoveryChangedError(corruptPath); }
      throw error;
    }
    return {
      corruptPath,
      finalObject: current.finalObject,
    };
  });
}
