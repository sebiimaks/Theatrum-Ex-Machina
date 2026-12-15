import type { OnDestroy, ElementRef, OnChanges } from '@angular/core';
import { ChangeDetectorRef, Component, inject, input, output, viewChild } from '@angular/core';

import { AutoTagsSaveService } from './tags-save.service';
import { AutoTagsService, type WordAndFreq } from './autotags.service';

import { slowFadeIn, donutAppear, metaAppear } from '../../common/animations';

@Component({
  standalone: false,
  selector: 'app-tags-component',
  templateUrl: 'tags.component.html',
  styleUrls: ['../search-input.scss',
              '../../fonts/icons.scss',
              '../wizard-button.scss',
              'tags.component.scss'],
  animations: [slowFadeIn, donutAppear, metaAppear]
})
export class TagsComponent implements OnChanges, OnDestroy {

  readonly revision = input.required<number>();
  readonly catalogueReadOnly = input(false);

  readonly tagClicked = output<string>();

  readonly filterInput = viewChild<ElementRef>('filterInput');

  oneWordTags: WordAndFreq[] = [];
  twoWordTags: WordAndFreq[] = [];

  editMode = false;

  showEdit = false;

  loading = true;
  failed = false;
  private session = -1;
  private request = 0;
  private refreshTimer: ReturnType<typeof setTimeout>;
  private focusTimer: ReturnType<typeof setTimeout>;
  private statusTimer: ReturnType<typeof setTimeout>;

  currentAdding = '';
  currentFiltering = '';

  statusMessage = '';
  showingStatusMessage = false;

  minimumFrequency = 0;

  private readonly autoTagsSaveService = inject(AutoTagsSaveService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly tagsService = inject(AutoTagsService);

  ngOnChanges(): void {
    const newSession = this.session !== this.autoTagsSaveService.session;
    if (newSession) {
      this.session = this.autoTagsSaveService.session;
      this.editMode = this.showEdit = this.showingStatusMessage = false;
      this.currentAdding = this.currentFiltering = '';
      this.minimumFrequency = 0;
    }
    this.refresh(newSession);
  }

  refresh(immediate = true): void {
    const request = ++this.request;
    clearTimeout(this.refreshTimer);
    clearTimeout(this.focusTimer);
    this.oneWordTags = [];
    this.twoWordTags = [];
    this.failed = false;
    this.loading = true;

    const start = () => {
      if (request !== this.request || this.session !== this.autoTagsSaveService.session) { return; }
      this.tagsService.generateAllTags(() =>
        new Worker(new URL('./tags.worker', import.meta.url), { type: 'module' }),
      ).then(result => {
        if (request !== this.request || this.session !== this.autoTagsSaveService.session) { return; }
        if (result === 'stale' || (result === 'ready' && !this.tagsService.isReady())) {
          this.refresh(false);
          return;
        }
        this.loading = false;
        this.failed = result === 'failed';
        if (!this.failed) {
          this.oneWordTags = this.tagsService.getOneWordTags();
          this.twoWordTags = this.tagsService.getTwoWordTags();
          if (!this.showEdit) {
            this.showEdit = true;
            this.focusTimer = setTimeout(() => this.filterInput()?.nativeElement.focus(), 350);
          }
        }
        this.cd.markForCheck();
      });
    };
    // An active scan can deliver hundreds of revisions in quick succession.
    if (immediate) { start(); }
    else { this.refreshTimer = setTimeout(start, 200); }
  }

  /**
   * Emit string to home component to search for this string
   * if in `editMode` update tags accordingly
   */
  tagWasClicked(tag: string): void {
    if (this.loading || this.session !== this.autoTagsSaveService.session || !this.tagsService.isReady()) { return; }
    if (this.editMode && !this.catalogueReadOnly()) {

      this.tagsService.removeTag(tag);
      this.autoTagsSaveService.addRemoveTag(tag);

      if (tag.includes(' ')) {
        this.twoWordTags = this.tagsService.getTwoWordTags();
      } else {
        this.oneWordTags = this.tagsService.getOneWordTags();
      }
    } else {
      this.tagClicked.emit(tag);
    }
  }

  addThisTag(): void {
    if (this.catalogueReadOnly() || this.loading
        || this.session !== this.autoTagsSaveService.session || !this.tagsService.isReady()) { return; }
    const tagToAdd: string = this.currentAdding.trim();

    if (tagToAdd === '') {
      this.currentAdding = '';

    } else if (this.tagsService.canWeAdd(tagToAdd)) {
      this.autoTagsSaveService.addAddTag(tagToAdd);

      if (tagToAdd.includes(' ')) {
        this.twoWordTags = this.tagsService.getTwoWordTags();
      } else {
        this.oneWordTags = this.tagsService.getOneWordTags();
      }

      this.showStatusMessage('TAGS.addSuccess');
      this.currentAdding = '';

    } else {
      this.showStatusMessage('TAGS.alreadyExists');
    }
  }

  /**
   * Toggle edit mode (to allow deletion of tags)
   */
  startEditMode(): void {
    this.editMode = !this.catalogueReadOnly() && !this.editMode;
  }

  /**
   * Temporarily show a message to the user
   * Used to show success or error when adding a tag
   * @param message
   */
  showStatusMessage(message: string): void {
    this.statusMessage = message;
    this.showingStatusMessage = true;
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.showingStatusMessage = false;
    }, 1500);
  }

  /**
   * Set the minimum frequency to show
   * @param min minimum frequency to show
   */
  selectMinFrequency(min: string): void {
    this.minimumFrequency = parseInt(min, 10) || 0;
  }

  /**
   * Clear current tag search if present, otherwise allow app to close the modal
   * @param event
   */
  tagInputEscapePress(event: KeyboardEvent): void {
    if (this.currentFiltering.length) {
      event.preventDefault();
      event.stopPropagation();
      this.currentFiltering = '';
    }
  }

  ngOnDestroy(): void {
    this.request++;
    clearTimeout(this.refreshTimer);
    clearTimeout(this.focusTimer);
    clearTimeout(this.statusTimer);
  }

}
