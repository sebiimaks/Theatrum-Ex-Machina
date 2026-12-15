import { Injectable } from '@angular/core';
import * as path from 'path';

import {
  attachKnownLocationsFromSnapshot,
  type FolderFileSnapshot,
  reconcileMissingFolderEntriesInScope,
} from '../../../../interfaces/folder-rescan';
import type { SourceFolderScanProgress } from '../../../../interfaces/source-folder-scan';
import type { ImageElement, InputSources } from '../../../../interfaces/final-object.interface';
import {
  configuredSourceRootsEqual,
  isSourceFolderWithinScope,
  normalizeSourceFolderRelativePath,
} from '../../../../interfaces/source-folder-path';

export type InputSourceConnected = Record<number, boolean>; // matches InputSources number, boolean represents if folder is connected

type ScanResult =
  | { status: 'stale' }
  | { status: 'invalid'; scope: string }
  | { status: 'applied'; scope: string; changed: boolean; ambiguousPaths: number };

/** A partial or malformed file list cannot establish that other files are missing. */
function validSnapshot(files: FolderFileSnapshot, root: string, scope: string): boolean {
  if (!(files instanceof Map)) {
    return false;
  }
  const directory = path.resolve(root, scope);
  for (const [file, present] of files) {
    if (present !== 1 || typeof file !== 'string' || file.includes('\0') || !path.isAbsolute(file)) {
      return false;
    }
    const relative = path.relative(directory, file);
    // Missing-file checks use exact Map keys. Accept only the same spelling
    // that path.join produces, even if a different spelling resolves inside.
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep)
        || path.isAbsolute(relative) || path.join(directory, relative) !== file) {
      return false;
    }
  }
  return true;
}

@Injectable()
export class SourceFolderService {

  selectedSourceFolder: InputSources = {};

  sourceFolderConnected: InputSourceConnected = {};

  currentlyScanning: Map<number, boolean> = new Map();
  readonly scanProgress = new Map<number, SourceFolderScanProgress>();

  private readonly activeRelativeScanScopes = new Map<number, string>();
  private readonly discoveredDirectoryPaths = new Map<number, Set<string>>();
  private discoveredDirectoryRevision = 0;

  matchesSourcePath(sourceIndex: number, root: string): boolean {
    const current = this.selectedSourceFolder[sourceIndex]?.path;
    return typeof current === 'string' && path.isAbsolute(current)
      && typeof root === 'string' && path.isAbsolute(root)
      && configuredSourceRootsEqual(current, root);
  }

  reconcileScan(
    catalogue: ImageElement[],
    sourceIndex: number,
    files: FolderFileSnapshot,
    root: string,
    relativeScope: string,
    directories: string[],
  ): ScanResult {
    let scope: string;
    try {
      scope = normalizeSourceFolderRelativePath(relativeScope);
    } catch {
      return { status: 'stale' };
    }
    // A previous root can finish after the same index and scope have been reused.
    if (this.getActiveScanScope(sourceIndex) !== scope || !this.matchesSourcePath(sourceIndex, root)) {
      return { status: 'stale' };
    }
    // Use the verified scan root for both validation and lookup. On Windows
    // its case may differ from the catalogue's spelling of the same folder.
    if (!validSnapshot(files, root, scope)
        || !this.replaceDiscoveredDirectoriesInScope(sourceIndex, scope, directories)) {
      return { status: 'invalid', scope };
    }

    const attached = attachKnownLocationsFromSnapshot(catalogue, sourceIndex, this.selectedSourceFolder, files);
    const missing = reconcileMissingFolderEntriesInScope(catalogue, sourceIndex, root, scope, files);
    return {
      status: 'applied',
      scope,
      changed: attached.changedEntries > 0 || missing.changedEntries > 0,
      ambiguousPaths: attached.ambiguousPaths,
    };
  }

  getDiscoveredDirectoryRevision(): number {
    return this.discoveredDirectoryRevision;
  }

  /** Return a stable copy so callers cannot mutate the transient cache. */
  getDiscoveredDirectories(sourceIndex: number): readonly string[] {
    if (!this.isValidSourceIndex(sourceIndex)) {
      return [];
    }

    return Array.from(this.discoveredDirectoryPaths.get(sourceIndex) || [])
      .sort((left: string, right: string) => left.localeCompare(right, 'en-US'));
  }

  /**
   * Replace only the successfully scanned subtree. Paths in sibling branches
   * remain intact, and an invalid update leaves the existing cache unchanged.
   */
  replaceDiscoveredDirectoriesInScope(
    sourceIndex: number,
    relativeScope: unknown,
    discoveredPaths: readonly unknown[],
  ): boolean {
    if (!this.isValidSourceIndex(sourceIndex) || !Array.isArray(discoveredPaths)) {
      return false;
    }

    let normalizedScope: string;
    const normalizedPaths = new Set<string>();
    try {
      normalizedScope = normalizeSourceFolderRelativePath(relativeScope);
      discoveredPaths.forEach((relativePath: unknown) => {
        const normalizedPath = normalizeSourceFolderRelativePath(relativePath);
        if (isSourceFolderWithinScope(normalizedPath, normalizedScope)) {
          normalizedPaths.add(normalizedPath);
        }
      });
    } catch {
      return false;
    }

    if (normalizedScope !== '') {
      normalizedPaths.add(normalizedScope);
    }

    const nextPaths = new Set(this.discoveredDirectoryPaths.get(sourceIndex) || []);
    Array.from(nextPaths).forEach((existingPath: string) => {
      if (isSourceFolderWithinScope(existingPath, normalizedScope)) {
        nextPaths.delete(existingPath);
      }
    });
    normalizedPaths.forEach((relativePath: string) => nextPaths.add(relativePath));
    const previousPaths = this.discoveredDirectoryPaths.get(sourceIndex) || new Set<string>();
    const pathsChanged = previousPaths.size !== nextPaths.size
      || Array.from(previousPaths).some((existingPath: string) => !nextPaths.has(existingPath));
    if (pathsChanged) {
      this.discoveredDirectoryPaths.set(sourceIndex, nextPaths);
      this.discoveredDirectoryRevision++;
    }
    return true;
  }

  setActiveScanScope(sourceIndex: number, relativeScope: unknown): boolean {
    if (!this.isValidSourceIndex(sourceIndex)) {
      return false;
    }

    try {
      this.activeRelativeScanScopes.set(
        sourceIndex,
        normalizeSourceFolderRelativePath(relativeScope),
      );
      return true;
    } catch {
      return false;
    }
  }

  getActiveScanScope(sourceIndex: number): string | undefined {
    if (!this.isValidSourceIndex(sourceIndex)) {
      return undefined;
    }
    return this.activeRelativeScanScopes.get(sourceIndex);
  }

  clearActiveScanScope(sourceIndex: number): void {
    if (this.isValidSourceIndex(sourceIndex)) {
      this.activeRelativeScanScopes.delete(sourceIndex);
      this.scanProgress.delete(sourceIndex);
    }
  }

  /** Clear transient directory and scan state for one configured source. */
  clearSourceState(sourceIndex: number): void {
    if (!this.isValidSourceIndex(sourceIndex)) {
      return;
    }
    if (this.discoveredDirectoryPaths.delete(sourceIndex)) {
      this.discoveredDirectoryRevision++;
    }
    this.activeRelativeScanScopes.delete(sourceIndex);
    this.currentlyScanning.delete(sourceIndex);
    this.scanProgress.delete(sourceIndex);
  }

  /** Clear transient state when switching catalogues or starting over. */
  resetTransientState(): void {
    if (this.discoveredDirectoryPaths.size > 0) {
      this.discoveredDirectoryRevision++;
    }
    this.discoveredDirectoryPaths.clear();
    this.activeRelativeScanScopes.clear();
    this.currentlyScanning.clear();
    this.scanProgress.clear();
  }

  /**
   * Set all source folders to `NOT connected'
   */
  resetConnected(): void {
    this.sourceFolderConnected = {};
    Object.keys(this.selectedSourceFolder).forEach((key: string) => {
      this.sourceFolderConnected[key] = false;
    });
  }

  addCurrentScanning(sourceIndex: number): void {
    console.log('starting', sourceIndex);
    this.currentlyScanning.set(sourceIndex, true);
  }

  removeCurrentScanning(sourceIndex: number): void {
    console.log('stopping', sourceIndex);
    this.currentlyScanning.set(sourceIndex, false);
  }

  areAllFinishedScanning(): boolean {
    // Array.from returns something like `[[0, true], [5, false]]`
    const allStates: boolean[] = Array.from(this.currentlyScanning).map((element) => {
      return element[1];
    });

    return allStates.every(element => element === false);
  }

  private isValidSourceIndex(sourceIndex: number): boolean {
    return Number.isInteger(sourceIndex) && sourceIndex >= 0;
  }

}
