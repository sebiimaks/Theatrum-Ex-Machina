import type { OnDestroy } from '@angular/core';
import { Component, Input, computed, input, output, signal } from '@angular/core';

import { calculateFilmstripHoverPosition } from '../../../../../node/thumbnail-count';
import { FilePathService } from '../file-path.service';

import { metaAppear, textAppear } from '../../../common/animations';

import { ImageElementService } from './../../../services/image-element.service';
import type { ImageElement } from '../../../../../interfaces/final-object.interface';
import type { VideoClickEmit, RightClickEmit } from '../../../../../interfaces/shared-interfaces';

@Component({
  standalone: false,
  selector: 'app-thumbnail',
  templateUrl: './thumbnail.component.html',
  styleUrls: [
    '../clip-and-preview.scss',
    '../time-and-rez.scss',
    './thumbnail.component.scss',
    '../import-error-placeholder.scss',
    '../selected.scss'
  ],
  animations: [textAppear, metaAppear]
})
export class ThumbnailComponent implements OnDestroy {

  readonly refreshPlaylist = output<void>();
  readonly rightClick = output<RightClickEmit>();
  readonly sheetClick = output<void>();
  readonly videoClick = output<VideoClickEmit>();

  readonly heartPressed = output<void>();

  // A reused card must update its computed preview URLs as well as its frame.
  private readonly currentVideo = signal<ImageElement>(undefined);

  @Input()
  set video(item: ImageElement) {
    this.stopCycling();
    this.previewFrame = undefined;
    this.currentVideo.set(item);
  }

  get video(): ImageElement {
    return this.currentVideo();
  }

  readonly compactView = input<boolean>();
  readonly connected = input<boolean>();
  readonly darkMode = input<boolean>();
  readonly elHeight = input<number>();
  readonly elWidth = input<number>();
  readonly folderPath = input<string>();
  readonly hoverScrub = input<boolean>();
  readonly hubName = input<string>();
  readonly imgHeight = input<number>();
  readonly largerFont = input<boolean>();
  readonly returnToFirstScreenshot = input<boolean>();
  readonly showCleanNameInCompactView = input(false);
  readonly showFavorites = input<boolean>();
  readonly showMeta = input<boolean>();
  readonly thumbAutoAdvance = input<boolean>();

  readonly firstFilePath = computed(() => this.filePathService.createFilePath(
    this.folderPath(), this.hubName(), 'thumbnails', this.video.hash, false, this.video.uuid,
  ));
  readonly folderThumbPaths = computed(() => this.video.hash.split(':').slice(0, 4).map(
    (hash) => this.filePathService.createFilePath(
      this.folderPath(), this.hubName(), 'thumbnails', hash, false, this.video.uuid,
    ),
  ));
  readonly fullFilePath = computed(() => this.filePathService.createFilePath(
    this.folderPath(), this.hubName(), 'filmstrips', this.video.hash,
  ));
  private previewFrame?: number;
  private scrollInterval?: ReturnType<typeof setInterval>;

  constructor(
    public filePathService: FilePathService,
    public imageElementService: ImageElementService,
  ) { }

  private get frameCount(): number {
    const { screens, metadataImportFailed } = this.video;
    return !metadataImportFailed && Number.isSafeInteger(screens) && screens > 0 ? screens : 0;
  }

  // An absent frame means the standalone cover. Read the saved default live
  // because the Inspector can change it without replacing the catalogue row.
  private get displayedFrame(): number | undefined {
    const frame = this.previewFrame ?? this.video.defaultScreen;
    return Number.isInteger(frame) && frame >= 0 && frame < this.frameCount ? frame : undefined;
  }

  get hover(): boolean {
    return this.displayedFrame !== undefined;
  }

  get percentOffset(): number {
    const frame = this.displayedFrame;
    return frame ? 100 * frame / this.frameCount : 0;
  }

  mouseEntered(): void {
    this.stopCycling();
    if (!this.frameCount || (!this.thumbAutoAdvance() && !this.hoverScrub())) {
      return;
    }
    this.previewFrame = this.displayedFrame ?? 0;
    if (this.thumbAutoAdvance() && this.frameCount > 1) {
      this.scrollInterval = setInterval(() => {
        if (!this.thumbAutoAdvance() || this.frameCount <= 1) {
          this.stopCycling();
          return;
        }
        this.previewFrame = ((this.displayedFrame ?? 0) + 1) % this.frameCount;
      }, 750);
    }
  }

  mouseLeft(): void {
    this.stopCycling();
    if (this.returnToFirstScreenshot()) {
      this.previewFrame = undefined;
    }
  }

  mouseIsMoving(event: MouseEvent): void {
    if (this.hoverScrub() && this.frameCount) {
      const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
      this.previewFrame = calculateFilmstripHoverPosition(
        this.frameCount, bounds.width, bounds.width, event.clientX - bounds.left,
      ).frameIndex;
    }
  }

  clickVideo(mouseEvent: PointerEvent, doubleClick = false): void {
    const thumbIndex = this.frameCount ? this.displayedFrame ?? 0 : undefined;
    this.videoClick.emit({ mouseEvent, thumbIndex, doubleClick });
  }

  private stopCycling(): void {
    if (this.scrollInterval !== undefined) {
      clearInterval(this.scrollInterval);
      this.scrollInterval = undefined;
    }
  }

  ngOnDestroy(): void {
    this.stopCycling();
  }

  openDetailsView(leftClick: PointerEvent): void {
    leftClick.stopPropagation()

    this.sheetClick.emit();
  }

  toggleHeart(leftClick: PointerEvent): void {
    leftClick.stopPropagation();

    this.imageElementService.toggleHeart(this.video.index);
    this.heartPressed.emit();
  }

  togglePlaylist(leftClick: PointerEvent): void {
    leftClick.stopPropagation();

    this.imageElementService.updatePlaylist(this.video.index);
    this.refreshPlaylist.emit();
  }

}
