import type { PipeTransform } from '@angular/core';
import { Pipe, inject } from '@angular/core';

import { TranslateService } from '@ngx-translate/core';

import { AutoTagsService } from './autotags.service';

@Pipe({
  standalone: false,
  name: 'tagMatchPipe'
})
export class TagMatchPipe implements PipeTransform {

  private readonly autoTagsService = inject(AutoTagsService);
  private readonly translate = inject(TranslateService);

  /** Angular's pure pipe must also refresh when the query stays unchanged during a rescan. */
  transform(query: string, revision: number): string {
    if (query === '') {
      return '';
    } else {
      return this.autoTagsService.findMatches(query).toString() + ' ' + this.translate.instant('SIDEBAR.found');
    }
  }

}
