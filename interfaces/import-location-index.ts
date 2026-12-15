import { findDeletedMetadataOrigin } from './date-added';
import type { ImageElement, ImageLocation } from './final-object.interface';
import { isMetadataImportFailure } from './final-object.interface';
import { getImageLocations } from './media-locations';

// The legacy recovery checks compare exact preferred fields, including the
// spelling of the partial path. Only physical overlap uses a normalised path.
function preferredKey(entry: ImageElement): string {
  return ['preferred', Number(entry.inputSource), entry.partialPath, entry.fileName].join('\0');
}

function physicalKey(path: string): string {
  // Keep a single string per path. Concatenation can retain the entire
  // chain of intermediate strings produced by path resolution.
  return ['physical', path].join(':');
}

function statKey(entry: ImageElement): string {
  return `stat:${entry.birthtime}:${entry.fileSize}:${entry.mtime}`;
}

/**
 * Index the current catalogue by array position. Rebuild lazily on replacement
 * or invalidation. The owner reports individual row changes with update() and
 * invalidates on reordering, source remapping or bulk changes to locations.
 */
export class ImportLocationIndex {
  private catalogue: readonly ImageElement[] = [];
  // Most keys have exactly one position. Allocate a set only on collision.
  private readonly positions = new Map<string, number | Set<number>>();
  private keysByPosition: string[][] = [];

  constructor(private readonly physicalPathKey: (location: ImageLocation) => string) {}

  forCatalogue(catalogue: readonly ImageElement[]): this {
    if (this.catalogue !== catalogue || this.keysByPosition.length !== catalogue.length) {
      this.invalidate();
      this.catalogue = catalogue;
      catalogue.forEach((entry, position) => this.add(entry, position));
    }
    return this;
  }

  /** Only for an unchanged, shallow copy created to refresh the gallery. */
  adoptCopy(previous: readonly ImageElement[], next: readonly ImageElement[]): void {
    if (this.catalogue === previous && next.length === this.keysByPosition.length) {
      this.catalogue = next;
    } else {
      this.invalidate();
    }
  }

  invalidate(): void {
    this.catalogue = [];
    this.positions.clear();
    this.keysByPosition = [];
  }

  /** Call immediately after appending, replacing or editing a single entry. */
  update(position: number): void {
    if (!this.catalogue[position] || position > this.keysByPosition.length) {
      this.invalidate();
      return;
    }
    for (const key of this.keysByPosition[position] || []) {
      const current = this.positions.get(key);
      if (current instanceof Set) {
        current.delete(position);
        if (current.size === 1) {
          this.positions.set(key, current.values().next().value);
        }
      } else {
        this.positions.delete(key);
      }
    }
    this.add(this.catalogue[position], position);
  }

  overlaps(physicalPath: string): readonly number[] {
    return this.lookup(physicalKey(physicalPath)).sort((a, b) => a - b);
  }

  failedIndex(incoming: ImageElement): number {
    // The import_error tag can be edited independently of location changes.
    // Check it live, preserving the old findIndex order after a row update.
    const matches = this.lookup(preferredKey(incoming)).sort((a, b) => a - b);
    for (const position of matches) {
      const entry = this.catalogue[position];
      if (isMetadataImportFailure(entry)
          && Number(entry.inputSource) === Number(incoming.inputSource)
          && entry.partialPath === incoming.partialPath && entry.fileName === incoming.fileName) {
        return position;
      }
    }
    return -1;
  }

  recoveryIndex(incoming: ImageElement): number {
    // Narrow the original recovery algorithm to all possible matches. The
    // same row may match several keys but must only count once for ambiguity.
    const positions = new Set(this.lookup(preferredKey(incoming)));
    // Deleted files can move between sources. Missing files only qualify
    // within their own source, so an offline copy cannot mask a stat match.
    const source = Number(incoming.inputSource);
    const eligible = (key: string): number[] => {
      const matches = this.lookup('deleted:' + key);
      if (Number.isInteger(source)) {
        return matches.concat(this.lookup(`missing:${source}:${key}`));
      }
      return matches;
    };
    const hashes = incoming.hash ? eligible('hash:' + incoming.hash) : [];
    // When there are matching hashes the resolver only compares their stats.
    // Avoid walking unrelated rows with identical (often zero) file stats.
    for (const position of hashes.length ? hashes : eligible(statKey(incoming))) {
      positions.add(position);
    }
    if (!positions.size) { return -1; }

    const candidates = Array.from(positions, position => this.catalogue[position]);
    const origin = findDeletedMetadataOrigin(incoming, candidates);
    if (origin) {
      for (const position of positions) {
        if (this.catalogue[position] === origin) { return position; }
      }
    }
    return -1;
  }

  private lookup(key: string): number[] {
    const value = this.positions.get(key);
    if (value === undefined) { return []; }
    return typeof value === 'number' ? [value] : Array.from(value);
  }

  private add(entry: ImageElement, position: number): void {
    const keys = [preferredKey(entry)];
    if (entry.deleted === true || entry.missing === true) {
      const scope = entry.deleted === true ? 'deleted:' : `missing:${Number(entry.inputSource)}:`;
      if (entry.hash) { keys.push(scope + 'hash:' + entry.hash); }
      keys.push(scope + statKey(entry));
    }
    if (entry.deleted !== true) {
      try {
        for (const location of getImageLocations(entry)) {
          // Multiple aliases of one video may resolve to the same file.
          try {
            const key = physicalKey(this.physicalPathKey(location));
            if (!keys.includes(key)) { keys.push(key); }
          } catch {
            // Another source of this entry may still be available.
          }
        }
      } catch {
        // A malformed location list must not stop the rest of the import.
      }
    }

    // Compact the growable array before retaining one per catalogue row.
    this.keysByPosition[position] = keys.slice();
    for (const key of keys) {
      const current = this.positions.get(key);
      if (current === undefined) {
        this.positions.set(key, position);
      } else if (typeof current === 'number') {
        this.positions.set(key, new Set([current, position]));
      } else {
        current.add(position);
      }
    }
  }
}
