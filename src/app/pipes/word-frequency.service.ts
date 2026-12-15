import { Injectable } from '@angular/core';

import { BehaviorSubject } from 'rxjs';

import { autoFileTagsRegex } from '../components/tags-auto/autotags.service';

import { AutoTagsSaveService } from '../components/tags-auto/tags-save.service';

export interface WordFreqAndHeight {
  word: string;
  freq: number;
  height?: number;
}

@Injectable()
export class WordFrequencyService { // Word Cloud

  wordMap: Map<string, number> = new Map();
  finalMapBehaviorSubject: BehaviorSubject<WordFreqAndHeight[]> = new BehaviorSubject([]);

  constructor(
    private autoTagsSaveService: AutoTagsSaveService
  ) { }

  /**
   * Reset the map to empty
   */
  public resetMap(): void {
    this.wordMap = new Map();
  }

  /** Drop both leftover counts and the rendered list before replacing a hub. */
  public clear(): void {
    this.resetMap();
    this.finalMapBehaviorSubject.next([]);
  }

  /**
   * Add each word from the file name to the wordMap via the `addWord` method
   * Ignore all words less than 3 characters long and any words in the hiddenTags list
   * Strip out all parantheses, brackets, and a few other words
   * @param filename
   */
  public addString(filename: string): void {
    const hiddenTags = this.autoTagsSaveService.getRemoveTags();
    const wordArray: string[] = filename.toLowerCase().match(autoFileTagsRegex) || [];
    wordArray.forEach(word => {
      if (word.length >= 3 && !hiddenTags.includes(word)) {
        this.addWord(word);
      }
    });
  }

  /**
   * Populate the frequency map
   * @param word
   */
  private addWord(word: string): void {
    if (this.wordMap.has(word)) {
      this.wordMap.set(word, this.wordMap.get(word) + 1);
    } else {
      this.wordMap.set(word, 1);
    }
  }

  /** A word can occur in several fields of the same video. Keep its full count. */
  public computeFrequencyArray(maximumToShow: number): void {
    const top = Array.from(this.wordMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, maximumToShow);
    this.wordMap.clear();

    // Keep the zero baseline for short lists. Equal frequencies use the same size.
    const largest = top[0]?.[1] ?? 0;
    const smallest = top.length === maximumToShow ? top.at(-1)?.[1] ?? 0 : 0;
    const range = largest - smallest;
    this.finalMapBehaviorSubject.next(top.map(([word, freq]) => ({
      word,
      freq,
      height: range ? 12 + (freq - smallest) * 10 / range : 22,
    })));
  }

}
