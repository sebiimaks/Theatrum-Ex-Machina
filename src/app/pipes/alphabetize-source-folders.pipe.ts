import type { KeyValue } from '@angular/common';
import type { PipeTransform } from '@angular/core';
import { Pipe } from '@angular/core';
import type { SourceFolder } from '../../../interfaces/final-object.interface';

@Pipe({
  standalone: false,
  name: 'alphabetizeSourceFolders'
})
export class AlphabetizeSourceFoldersPipe implements PipeTransform {
  transform(folders: KeyValue<string, SourceFolder>[]): KeyValue<string, SourceFolder>[] {
    return folders.sort((a, b) => {
      if (a.value.path < b.value.path) return -1;
      if (a.value.path > b.value.path) return 1;
      return 0;
    });
  }
}
