import { Inject, Injectable } from '@angular/core';
import type { OnDestroy } from '@angular/core';
import type { Subscription } from 'rxjs';

import { ImageElementService } from '../../services/image-element.service';
import { AutoTagsSaveService } from './tags-save.service';

export interface WordAndFreq {
  word: string;
  freq: number;
  prefix: string; // filled in inside alphabetPrefixPipe
}

export const autoFileTagsRegex = /[\p{L}\d]+/ug;

export function automaticTagText(name: string): string {
  return (name.toLowerCase().match(autoFileTagsRegex) || []).join(' ');
}

type GenerationResult = 'ready' | 'failed' | 'stale';

interface Generation {
  revision: number;
  names: string[];
  result: Promise<GenerationResult>;
  cancel?: () => void;
}

@Injectable()
export class AutoTagsService implements OnDestroy {
  private generation?: Generation;
  private readonly sessionReset: Subscription;
  private oneWordFreqMap = new Map<string, number>();
  private twoWordFreqMap = new Map<string, number>();
  private onlyFileNames: string[] = [];

  constructor(
    @Inject(AutoTagsSaveService) private readonly autoTagsSaveService: AutoTagsSaveService,
    @Inject(ImageElementService) private readonly images: ImageElementService,
  ) {
    // A hub can be replaced while the dialog is closed, even at the same path.
    this.sessionReset = autoTagsSaveService.sessionChanged.subscribe(() => this.resetState());
  }

  ngOnDestroy(): void {
    this.sessionReset.unsubscribe();
    this.resetState();
  }

  private resetState(): void {
    this.generation?.cancel?.();
    this.generation = undefined;
    this.oneWordFreqMap.clear();
    this.twoWordFreqMap.clear();
    this.onlyFileNames = [];
  }

  public isReady(): boolean {
    return this.generation?.revision === this.images.changes.currentRevision && !this.generation.cancel;
  }

  /** Notes and playback history also advance the revision. Reuse work if the input is identical. */
  private matchesCatalogue(generation: Generation): boolean {
    if (this.generation !== generation) { return false; }
    if (generation.revision === this.images.changes.currentRevision) { return true; }
    let index = 0;
    for (const item of this.images.imageElements) {
      if (!item.deleted && generation.names[index++] !== item.cleanName) { return false; }
    }
    if (index !== generation.names.length) { return false; }
    generation.revision = this.images.changes.currentRevision;
    return true;
  }

  /** Share a calculation across rapid closes and reopens. Never expose partial results. */
  public generateAllTags(createWorker: () => Worker): Promise<GenerationResult> {
    if (this.generation && this.matchesCatalogue(this.generation)) {
      return this.generation.result;
    }

    this.resetState();
    const names = this.images.imageElements.filter(item => !item.deleted).map(item => item.cleanName);
    let resolve: (result: GenerationResult) => void;
    const generation: Generation = {
      names,
      revision: this.images.changes.currentRevision,
      result: new Promise<GenerationResult>(done => { resolve = done; }),
    };
    this.generation = generation;

    let worker: Worker;
    const finish = (result: GenerationResult): void => {
      if (!generation.cancel) { return; }
      generation.cancel = undefined;
      if (worker) {
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
      }
      if (result !== 'ready') { this.generation = undefined; }
      resolve(result);
    };
    generation.cancel = () => finish('stale');

    try {
      const cleaned = names.map(automaticTagText);
      const singles = new Map<string, number>();
      for (const name of cleaned) {
        for (const word of name.split(' ')) {
          if (word.length >= 3) { singles.set(word, (singles.get(word) || 0) + 1); }
        }
      }
      // Include less frequent words while finding candidate pairs.
      singles.forEach((count, word) => { if (count < 3) { singles.delete(word); } });

      worker = createWorker();
      worker.onerror = worker.onmessageerror = () => finish('failed');
      worker.onmessage = ({ data }: MessageEvent<Map<string, number>>) => {
        if (!generation.cancel) { return; }
        if (!this.matchesCatalogue(generation)) { return finish('stale'); }
        if (!(data instanceof Map)) { return finish('failed'); }

        try {
          this.publish(cleaned, singles, data);
          finish('ready');
        } catch {
          finish('failed');
        }
      };
      worker.postMessage({ onlyFileNames: cleaned, oneWordFreqMap: singles });
    } catch {
      finish('failed');
    }
    return generation.result;
  }

  /** Apply the latest user overrides before publishing either column. */
  private publish(names: string[], singles: Map<string, number>, pairs: Map<string, number>): void {
    singles.forEach((count, word) => { if (count < 5) { singles.delete(word); } });
    pairs.forEach((count, pair) => {
      if (typeof pair !== 'string' || !Number.isSafeInteger(count)) {
        throw new Error('Invalid automatic tag result');
      }
      if (count < 3) { pairs.delete(pair); }
      else { pair.split(' ').forEach(word => singles.delete(word)); }
    });
    for (const tag of this.autoTagsSaveService.getAddTags()) {
      const tags = tag.includes(' ') ? pairs : singles;
      tags.set(tag, this.countMatches(names, tag));
    }
    for (const tag of this.autoTagsSaveService.getRemoveTags()) {
      const tags = tag.includes(' ') ? pairs : singles;
      tags.delete(tag);
    }
    this.onlyFileNames = names;
    this.oneWordFreqMap = singles;
    this.twoWordFreqMap = pairs;
  }

  private alphabetize(tags: Map<string, number>): WordAndFreq[] {
    return Array.from(tags, ([word, freq]) => ({ word, freq, prefix: undefined }))
      .sort((a, b) => a.word < b.word ? -1 : 1);
  }

  public getOneWordTags(): WordAndFreq[] {
    return this.isReady() ? this.alphabetize(this.oneWordFreqMap) : [];
  }

  public getTwoWordTags(): WordAndFreq[] {
    return this.isReady() ? this.alphabetize(this.twoWordFreqMap) : [];
  }

  public findMatches(query: string): number {
    return this.isReady() ? this.countMatches(this.onlyFileNames, query) : 0;
  }

  private countMatches(names: string[], query: string): number {
    const lowerCase = query.toLowerCase();
    return names.reduce((total, name) => total + Number(name.includes(lowerCase)), 0);
  }

  private mapForTag(tag: string): Map<string, number> {
    return tag.includes(' ') ? this.twoWordFreqMap : this.oneWordFreqMap;
  }

  public canWeAdd(tag: string): boolean {
    const tags = this.mapForTag(tag);
    if (!this.isReady() || tags.has(tag)) { return false; }
    tags.set(tag, this.findMatches(tag));
    return true;
  }

  public removeTag(tag: string): void {
    if (this.isReady()) { this.mapForTag(tag).delete(tag); }
  }
}
