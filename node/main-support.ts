/*
 * This whole file is meant to contain only PURE functions
 *
 * There should be no side-effects of running any of them
 * They should depend only on their inputs and behave exactly
 * the same way each time they run no matter the outside state
 */

import type { VhaGlobals } from './main-globals';
import { GLOBALS } from './main-globals'; // TODO -- eliminate dependence on `GLOBALS` in this file!

import * as path from 'path';

const execFile = require('child_process').execFile;
import { ffprobePath } from './media-tool-paths';
const fs = require('fs');
const hash = require('object-hash');
const hasher = require('crypto').createHash;
import type { Stats } from 'fs';

import type { ImportStage } from '../interfaces/electron-bridge';
import type { FinalObject, ImageElement, ScreenshotSettings, InputSources, ResolutionString } from '../interfaces/final-object.interface';
import { NewImageElement } from '../interfaces/final-object.interface';
import {
  getImageLocations,
  normalizeImageElementLocations,
  removeImageLocationsForSource,
} from '../interfaces/media-locations';
import { shouldStartSourceOnCatalogueSetup } from '../interfaces/folder-scan-startup';
import { startFileSystemWatching, resetWatchers } from './main-extract-async';
import { writeVhaJsonAtomically } from './vha-file-persistence';
import {
  buildFfprobeArguments,
  isUsablePersistedSourcePath,
  requireAuthorizedSourceRoot,
} from './local-operation-safety';
import { getFfprobeTimeoutMs } from './media-import-resilience';
import { calculateScreenshotCount } from './thumbnail-count';

interface ResolutionMeta {
  label: ResolutionString;
  bucket: number;
}

interface ffprobeJSON {
  streams: ffprobeStream[];
  format: ffprobeFormat;
}

interface ffprobeStream {
  width: number;
  height: number;
  duration?: string;
  r_frame_rate?: string; // e.g. "25/1" or "30000/1001"
}

interface ffprobeFormat {
  duration: string;
  size: string;
}

/**
 * Return an HTML string for a path to a file
 * e.g. `C:\Some folder` becomes `C:/Some%20folder`
 * @param anyOsPath
 */
export function getHtmlPath(anyOsPath: string): string {
  // Windows was misbehaving
  // so we normalize the path (just in case) and replace all `\` with `/` in this instance
  // because at this point Electron will be showing images following the path provided
  // with the `file:///` protocol -- seems to work
  const normalizedPath: string = path.normalize(anyOsPath);
  const forwardSlashes: string = normalizedPath.replace(/\\/g, '/');
  return forwardSlashes.replace(/ /g, '%20');
}

/**
 * Label the video according to closest resolution label
 * @param width
 * @param height
 */
function labelVideo(width: number, height: number): ResolutionMeta {
  let label: ResolutionString = '';
  let bucket = 0.5;
  if (width === 3840 && height === 2160) {
    label = '4K';
    bucket = 3.5;
  } else if (width === 1920 && height === 1080) {
    label = '1080';
    bucket = 2.5;
  } else if (width === 1280 && height === 720) {
    label = '720';
    bucket = 1.5;
  } else if (width > 3840) {
    label = '4K+';
    bucket = 3.5;
  } else if (width > 1920) {
    label = '1080+';
    bucket = 2.5;
  } else if (width > 1280) {
    label = '720+';
    bucket = 1.5;
  }

  return { label: label, bucket: bucket };
}

/**
 * Alphabetizes an array of `ImageElement`
 * prioritizing the folder, and then filename
 */
export function alphabetizeFinalArray(imagesArray: ImageElement[]): ImageElement[] {
  return imagesArray.sort((x: ImageElement, y: ImageElement): number => {
    const folder1: string = x.partialPath.toLowerCase();
    const folder2: string = y.partialPath.toLowerCase();
    const file1: string = x.fileName.toLowerCase();
    const file2: string = y.fileName.toLowerCase();

    if (folder1 > folder2) {
      return 1;
    } else if (folder1 === folder2 && file1 > file2) {
      return 1;
    } else if (folder1 === folder2 && file1 === file2) {
      return 0;
    } else if (folder1 === folder2 && file1 < file2) {
      return -1;
    } else if (folder1 < folder2) {
      return -1;
    }
  });
}

/**
 * Generate the file size formatted as ### MB or #.# GB
 * THIS CODE DUPLICATES THE CODE IN `file-size.pipe.ts`
 *
 * (!) depends on GLOBALS.macVersion
 *     Mac uses base 10
 *     Win uses base  2
 *
 * @param fileSize
 */
function getFileSizeDisplay(sizeInBytes: number): string {
  if (sizeInBytes) {

    if (GLOBALS.macVersion) {
      const rounded = Math.round(sizeInBytes / 1000000);
      return (rounded > 999
                ? (rounded / 1000).toFixed(1) + ' GB'
                : rounded + ' MB');
    } else {
      const rounded = Math.round(sizeInBytes / 1048576);
      return (rounded > 999
                ? (rounded / 1024).toFixed(1) + ' GB'
                : rounded + ' MB');
    }

  } else {
    return '';
  }
}

/**
 * Generate duration formatted as X:XX:XX
 * @param numOfSec
 */

function getDurationDisplay(numOfSec: number): string {

  if (numOfSec === undefined || numOfSec === 0) {
    return '';
  } else {
    const hh = (Math.floor(numOfSec / 3600)).toString();
    const mm = (Math.floor(numOfSec / 60) % 60).toString();
    const ss = (Math.floor(numOfSec) % 60).toString();

    return (hh !== '0' ? hh + ':' : '')
         + (mm.length !== 2 ? '0' + mm : mm)
         + ':'
         + (ss.length !== 2 ? '0' : '') + ss;
  }
}


/**
 * Count the number of unique folders in the final array
 */
function countFoldersInFinalArray(imagesArray: ImageElement[]): number {
  const finalArrayFolderMap: Map<string, number> = new Map;
  imagesArray.forEach((element: ImageElement) => {
    if (!finalArrayFolderMap.has(element.partialPath)) {
      finalArrayFolderMap.set(element.partialPath, 1);
    }
  });
  return finalArrayFolderMap.size;
}

/**
 * Mark element as `deleted` (to remove as duplicate) if the previous element is identical
 * expect `alphabetizeFinalArray` to run first - so as to only compare adjacent elements
 * Unsure how duplicates can creep in to `ImageElement[]`, but at least they will be removed
 *
 *  !!! WARNING - currently does not merge the `tags` arrays (or other stuff)
 *  !!!           so tags and metadata could be lost :(
 *
 * @param imagesArray
 */
function markDuplicatesAsDeleted(imagesArray: ImageElement[]): ImageElement[] {

  let currentElement: ImageElement = NewImageElement();

  imagesArray.forEach((element: ImageElement) => {
    if (
         element.fileName    === currentElement.fileName
      && element.partialPath === currentElement.partialPath
      && element.inputSource === currentElement.inputSource
    ) {
      element.deleted = true;
    }
    currentElement = element;
  });

  return imagesArray;
}

/** Remove stale source associations and promote a configured survivor. */
export function retainConfiguredImageLocations(
  element: ImageElement,
  inputDirs: InputSources,
): boolean {
  normalizeImageElementLocations(element);
  const configuredSources = new Set(Object.keys(inputDirs));
  const sourcesToRemove = new Set(getImageLocations(element)
    .map(location => location.inputSource)
    .filter(sourceIndex => !configuredSources.has(String(sourceIndex))));
  sourcesToRemove.forEach((sourceIndex: number) => {
    removeImageLocationsForSource(element, sourceIndex);
  });
  return getImageLocations(element).length > 0;
}

/**
 * Write the final object into `vha` file
 *  -- this correctly alphabetizes all the videos
 *  -- it adds the correct number of folders in final array
 * @param finalObject   -- finalObject
 * @param pathToFile    -- the path with name of `vha` file to write to disk
 * @param done          -- function to execute when done writing the file
 */
export function writeVhaFileToDisk(finalObject: FinalObject, pathToTheFile: string, done): void {
  try {
    finalObject.images = finalObject.images.filter(element => !element.deleted);

    const catalogueEntryLabels = new Map<ImageElement, string>();
    finalObject.images.forEach((element, index) => {
      const entryNumber = Number.isSafeInteger(element.index) && element.index >= 0
        ? element.index + 1
        : index + 1;
      const entryName = [element.fileName, element.cleanName]
        .find(value => typeof value === 'string' && value.length > 0);
      catalogueEntryLabels.set(
        element,
        `Catalogue entry ${entryNumber}${entryName ? ` “${entryName}”` : ''}`,
      );
    });

    finalObject.images = stripOutTemporaryFields(finalObject.images);

    // Detach stale sources and retain a logical entry whenever another
    // configured location can still resolve it.
    finalObject.images = finalObject.images.filter((element, index) => {
      try {
        return retainConfiguredImageLocations(element, finalObject.inputDirs);
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${catalogueEntryLabels.get(element) || `Catalogue entry ${index + 1}`} has invalid media location data. ${errorMessage}`,
        );
      }
    });

    finalObject.images = alphabetizeFinalArray(finalObject.images); // needed for `default` sort to show proper order
    finalObject.images = markDuplicatesAsDeleted(finalObject.images); // expects `alphabetizeFinalArray` to run first
    finalObject.images = finalObject.images.filter(element => !element.deleted); // remove any marked in above method

    finalObject.numOfFolders = countFoldersInFinalArray(finalObject.images);

    const json = JSON.stringify(finalObject);
    writeVhaJsonAtomically(pathToTheFile, json).then(
      () => done(),
      (error: Error) => done(error),
    );
  } catch (error) {
    done(error);
  }
}

/**
 * Strip out all the temporary fields
 * @param imagesArray
 */
function stripOutTemporaryFields(imagesArray: ImageElement[]): ImageElement[] {
  imagesArray.forEach((element) => {
    delete(element.durationDisplay);
    delete(element.fileSizeDisplay);
    delete(element.index);
    delete(element.resBucket);
    delete(element.resolution);
    delete(element.selected);
    delete(element.uuid);
  });
  return imagesArray;
}

/* Only main-resolved media paths and display names can become playlist entries. */
export function serializeDotPlsFile(
  playlist: { cleanName: string; fullPath: string }[],
): string {
  if (playlist.some(entry => (
    !entry
    || typeof entry.cleanName !== 'string'
    || typeof entry.fullPath !== 'string'
    || !path.isAbsolute(entry.fullPath)
    || /[\0\r\n]/.test(entry.fullPath)
    || /[\0\r\n]/.test(entry.cleanName)
  ))) {
    throw new Error('The playlist contains an invalid media entry.');
  }

  const writeArray: string[] = [];

  writeArray.push('[playlist]');
  writeArray.push('NumberOfEntries=' + playlist.length);

  for (let i = 0; i < playlist.length; i++) {

    writeArray.push('File' + (i + 1) + '=' + playlist[i].fullPath );
    writeArray.push('Title' + (i + 1) + '=' + playlist[i].cleanName);
  }

  writeArray.push(''); // empty line at the end requested by VLC Wiki

  return writeArray.join('\n');
}

/**
 * Clean up the displayed file name
 * (1) remove extension
 * (2) replace underscores with spaces            "_"   => " "
 * (3) replace periods with spaces                "."   => " "
 * (4) replace multi-spaces with a single space   "   " => " "
 * @param original {string}
 * @return {string}
 */
export function cleanUpFileName(original: string): string {
  return original.split('.').slice(0, -1).join('.')   // (1)
                 .split('_').join(' ')                // (2)
                 .split('.').join(' ')                // (3)
                 .split(/\s+/).join(' ');             // (4)
}

/**
 * Iterates ffprobe output to find stream with the best resolution (just width, for now)
 *
 * @param metadata  the ffProbe metadata object
 */
function getBestStream(metadata: ffprobeJSON): ffprobeStream {
  try {
    // returns the stream with the greatest `width` property
    return metadata.streams.reduce((a, b) => a.width > b.width ? a : b);
  } catch (e) {
    // if metadata.streams is an empty array or something else is wrong with it
    // return an empty object so later calls to `stream.width` or `stream.height` do not throw exceptions
    return {} as ffprobeStream;
  }
}

/**
 * Return the duration from file by parsing metadata
 * @param metadata
 */
function getFileDuration(metadata: ffprobeJSON): string {
  if (metadata?.streams?.[0]?.duration) {

    return metadata.streams[0].duration;

  } else if (metadata?.format?.duration) {

    return   metadata.format.duration;
  } else {
    return "0";
  }
}

/**
 * Calculation of video bitrate in mb/s
 */
function getBitrate(fileSize: number, duration: number): number {
  if (!Number.isFinite(fileSize) || !Number.isFinite(duration) || duration <= 0) {
    return 0;
  }
  const bitrate = ((fileSize / 1000) / duration) / 1000;
  return Math.round(bitrate * 100) / 100;
}

/**
 * Return the average frame rate of files
 * ===========================================================================================
 *  TO SWITCH TO AVERAGE FRAME RATE,
 *  replace both instances of r_frame_rate with avg_frame_rate
 *  only in this method
 * ===========================================================================================
 * @param metadata
 */
 function getFps(metadata: ffprobeJSON): number {
   if (metadata?.streams?.[0]?.r_frame_rate) {
     const fps = metadata.streams[0].r_frame_rate;
     const fpsParts = fps.split('/');
     const evalFps = Number(fpsParts[0]) / Number(fpsParts[1]); // FPS is a fraction like `24000/1001`
     return Math.round(evalFps);
   } else {
     return 0;
   }
 }

// ===========================================================================================
// Other supporting methods
// ===========================================================================================

/**
 * Hash a given file using its size
 * @param pathToFile  -- path to file
 * @param stats -- Stats from `fs.stat(pathToFile)`
 */
async function hashFileAsync(pathToFile: string, stats: Stats): Promise<string> {
  const sampleSize = 16 * 1024;
  const sampleThreshold = 128 * 1024;
  const fileSize = stats.size;
  let data: Buffer;

  if (fileSize < sampleThreshold) {
    data = await fs.promises.readFile(pathToFile);
  } else {
    data = Buffer.alloc(sampleSize * 3);
    const fileHandle = await fs.promises.open(pathToFile, 'r');
    try {
      const positions = [0, Math.floor(fileSize / 2), fileSize - sampleSize];
      for (let index = 0; index < positions.length; index++) {
        let bytesRead = 0;
        while (bytesRead < sampleSize) {
          const result = await fileHandle.read(
            data,
            index * sampleSize + bytesRead,
            sampleSize - bytesRead,
            positions[index] + bytesRead,
          );
          if (result.bytesRead === 0) {
            throw new Error('Unexpected end of file while hashing media.');
          }
          bytesRead += result.bytesRead;
        }
      }
    } finally {
      await fileHandle.close();
    }
  }

  const bufferWithSize = Buffer.concat([data, Buffer.from(fileSize.toString())]);
  return hasher('md5').update(bufferWithSize.toString('hex')).digest('hex');
}

/**
 * Extracts information about a single file using `ffprobe`
 * Stores information into the ImageElement and returns it via callback
 * @param filePath              path to the file
 * @param screenshotSettings    ScreenshotSettings
 * @param callback
 */
export function extractMetadataAsync(
  filePath: string,
  screenshotSettings: ScreenshotSettings,
): Promise<ImageElement> {
  return new Promise((resolve, reject) => {
    let ffprobeArguments: string[];
    try {
      ffprobeArguments = buildFfprobeArguments(path.normalize(filePath));
    } catch (error) {
      reject(error);
      return;
    }

    execFile(ffprobePath, ffprobeArguments, {
      maxBuffer: 16 * 1024 * 1024,
      // Large or remote files can legitimately take longer than one minute to
      // inspect. A finite upper bound still prevents an orphaned probe process.
      timeout: getFfprobeTimeoutMs(filePath),
      windowsHide: true,
    }, (err, data, stderr) => {
      if (err) {
        reject(err);
      } else {
        let metadata: ffprobeJSON;
        try {
          metadata = JSON.parse(data);
        } catch (error) {
          reject(error);
          return;
        }
        const stream = getBestStream(metadata);
        const fileDuration = getFileDuration(metadata);
        const realFps = getFps(metadata);

        const duration = Math.round(parseInt(fileDuration, 10)) || 0;
        const origWidth = stream.width || 0; // ffprobe does not detect it on some MKV streams
        const origHeight = stream.height || 0;

        fs.stat(filePath, (err2, fileStat) => {
          if (err2) {
            reject(err2);
            return;
          }

          const imageElement = NewImageElement();
          imageElement.birthtime = Math.round(fileStat.birthtimeMs);
          imageElement.duration  = duration;
          imageElement.fileSize  = fileStat.size;
          imageElement.height    = origHeight;
          imageElement.mtime     = Math.round(fileStat.mtimeMs);
          imageElement.screens   = calculateScreenshotCount(screenshotSettings, duration);
          imageElement.width     = origWidth;
          imageElement.fps       = realFps;

          hashFileAsync(filePath, fileStat).then((hash) => {
            imageElement.hash = hash;
            resolve(imageElement);
          }, reject);

        });

      }
    });
  });
}

/**
 * Sends progress to Angular App
 * @param current number
 * @param total number
 * @param stage ImportStage
 */
export function sendCurrentProgress(current: number, total: number, stage: ImportStage): void {
  GLOBALS.angularApp.sender.send('import-progress-update', current, total, stage);
  if (stage !== 'done') {
    GLOBALS.winRef.setProgressBar(current / total);
  } else {
    GLOBALS.winRef.setProgressBar(-1);
  }
}

/**
 * Parse additional extension string
 * @param additionalExtension string
 */
export function parseAdditionalExtensions(additionalExtension: string): string[] {
  return additionalExtension.split(',').map((token => {
    return token.trim();
  }));
}

/**
 * Send final object to Angular; uses `GLOBALS` as input!
 * @param finalObject
 * @param globals
 */
export function sendFinalObjectToAngular(
  finalObject: FinalObject,
  globals: VhaGlobals,
  catalogueSettingsNormalized = false,
): void {

  // finalObject.images = alphabetizeFinalArray(finalObject.images); // TODO -- check -- unsure if needed

  finalObject.images = insertTemporaryFields(finalObject.images);

  globals.angularApp.sender.send(
    'final-object-returning',
    finalObject,
    globals.currentlyOpenVhaFile,
    getHtmlPath(globals.selectedOutputFolder),
    catalogueSettingsNormalized,
    globals.catalogueAccessMode,
    ++globals.catalogueDeliveryRevision,
  );
}

/**
 * Writes / overwrites:
 *   unique index for default sort
 *   video resolution string
 *   resolution category for resolution filtering
 */
export function insertTemporaryFields(imagesArray: ImageElement[]): ImageElement[] {

  imagesArray.forEach((element, index) => {
    element = insertTemporaryFieldsSingle(element);
    element.index = index;                              // TODO -- rethink index -- maybe fix here ?
  });

  return imagesArray;
}

/**
 * Insert temporary fields but just for one file
 */
export function insertTemporaryFieldsSingle(element: ImageElement): ImageElement {

  if (!element.lastPlayed) element.lastPlayed = 0; // fix `.vha2` files created prior to v3.2.0

  // set resolution string & bucket
  const resolution: ResolutionMeta = labelVideo(element.width, element.height);
  element.durationDisplay = getDurationDisplay(element.duration);
  element.fileSizeDisplay = getFileSizeDisplay(element.fileSize);
  element.bitrate = getBitrate(element.fileSize, element.duration);
  element.resBucket = resolution.bucket;
  element.resolution = resolution.label;
  element.uuid = hash(element);

  return element;
}

/**
 * If .vha2 version 2, create `inputDirs` from `inputDir` and add `inputSource` into every element
 * Keep `inputDir` for backwards compatibility - in case user wants to come back to VHA2
 * @param finalObject
 */
export function upgradeToVersion3(finalObject: FinalObject): void {
  if (finalObject.version === 2) {
    console.log('OLD version file -- converting!');
    if (!('inputDir' in finalObject) || typeof finalObject.inputDir !== 'string') {
      throw new Error('The legacy catalogue does not contain a valid video folder.');
    }
    finalObject.inputDirs = {
      0: {
        path: finalObject.inputDir,
        watch: false
      }
    };
    finalObject.version = 3;
    finalObject.images.forEach((element: ImageElement) => {
      element.inputSource = 0;
      element.screens = calculateScreenshotCount(finalObject.screenshotSettings, element.duration);
      // update number of screens to account for too-many or too-few cases
      // as they were not handlede prior to version 3 release
    });
  }
}

/**
 * Start the first scan for a newly created catalogue. Reopening an existing
 * catalogue uses SourceFolderConnections to avoid blocking on offline roots.
 * @param inputDirs
 * @param currentImages currently saved catalogue entries, used to seed known paths
 * @param scanNonWatchingSources true only when a brand-new catalogue needs its first scan
 */
export function setUpDirectoryWatchers(
  inputDirs: InputSources,
  currentImages: ImageElement[],
  scanNonWatchingSources: boolean,
  allowWatchingAndScanning = true,
): void {

  resetWatchers(currentImages);
  // Only a committed open replaces the root map, even for a same-path reload.
  // An attempted switch can advance the generation and save a copy of inputDirs
  // while leaving this new catalogue responsible for its first scan.
  const sourceAuthority = GLOBALS.authorizedSourceFolderRealPaths;
  const catalogue = GLOBALS.currentlyOpenVhaFile;
  const sender = GLOBALS.angularApp?.sender;

  Object.keys(inputDirs).forEach((key: string) => {

    const pathToDir: string =    inputDirs[key].path;
    const shouldWatch: boolean = inputDirs[key].watch;

    if (!isUsablePersistedSourcePath(pathToDir)) {
      console.warn('Skipping an invalid persisted source-folder path.');
      return;
    }
    try {
      requireAuthorizedSourceRoot(
        pathToDir,
        Array.from(GLOBALS.authorizedSourceFolderPaths),
        GLOBALS.authorizedSourceFolderRealPaths,
      );
    } catch {
      console.warn('Skipping a source folder that has not been authorized for this session.');
      return;
    }

    // check if directory connected
    // Reading is sufficient for catalogue scans and playback. A read-only
    // external or network volume should still be treated as connected.
    fs.access(pathToDir, fs.constants.R_OK, (err: NodeJS.ErrnoException | null) => {

      if (!sender || sender !== GLOBALS.angularApp?.sender || sender.isDestroyed()
        || sourceAuthority !== GLOBALS.authorizedSourceFolderRealPaths
        || catalogue !== GLOBALS.currentlyOpenVhaFile
        || GLOBALS.selectedSourceFolders[key]?.path !== pathToDir || GLOBALS.readyToQuit) {
        return;
      }
      if (!err) {
        sender.send('directory-now-connected', parseInt(key, 10), pathToDir);

        if (
          allowWatchingAndScanning
          && shouldStartSourceOnCatalogueSetup(shouldWatch, scanNonWatchingSources)
          && (!shouldWatch || GLOBALS.authorizedSourceWatchPaths.has(pathToDir))
        ) {

          try {
            startFileSystemWatching(pathToDir, parseInt(key, 10), shouldWatch);
          } catch {
            sender.send('directory-now-disconnected', parseInt(key, 10), pathToDir);
          }
        }

      }

    });

  });
}
