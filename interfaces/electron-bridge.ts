import type { CatalogueMetadataDocument } from './catalogue-metadata-transfer';
import type { CatalogueAccessMode, CatalogueOpenIntent, CatalogueSaveResult } from './catalogue-session';
import type { FinalObject, ImageElement } from './final-object.interface';
import type { FolderFileSnapshot } from './folder-rescan';
import type { SavedSettings, SettingsObject } from './settings-object.interface';
import type { SupportedTrayView, SupportedView } from './shared-interfaces';
import type { SourceFolderScanProgress } from './source-folder-scan';
import type { SystemPrivacyKey, SystemPrivacyState } from './system-privacy';
import type {
  FolderThumbnailRegenerationProgress,
  FolderThumbnailRegenerationResult,
  ThumbnailCoreStatus,
} from './thumbnail-regeneration';
import type { WizardOptions } from './wizard-options.interface';
import type { SupportedLanguage } from '../src/app/common/app-state';
import type { SettingsButtonKey } from '../src/app/common/settings-buttons';

/**
 * The renderer's intentionally small Electron surface.  Keeping the channel
 * lists here lets both the preload boundary and Angular agree on the contract
 * without exposing Electron itself to page code.
 */
export const RENDERER_TO_MAIN_CHANNELS = [
  'add-missing-thumbnails',
  'app-to-touchBar',
  'cancel-current-import',
  'cancel-source-folder-scan',
  'cancel-folder-thumbnail-regeneration',
  'cancel-thumbnail-regeneration',
  'catalogue-open-request-consumed',
  'choose-input',
  'choose-output',
  'clean-old-thumbnails',
  'clear-recent-documents',
  'close-window',
  'configure-source-folder',
  'delete-video-file',
  'drag-video-out-of-electron',
  'just-started',
  'load-this-vha-file',
  'maximize-window',
  'minimize-window',
  'open-in-explorer',
  'open-media-file',
  'open-media-file-at-timestamp',
  'please-create-playlist',
  'please-open-url',
  'reconnect-this-folder',
  'regenerate-folder-thumbnails',
  'regenerate-thumbnails',
  'renderer-startup-complete',
  'replace-thumbnail',
  'rescan-source-folder-scope',
  'select-default-video-player',
  'set-app-icon-theme',
  'start-the-import',
  'start-watching-folder',
  'stop-watching-folder',
  'system-messages-updated',
  'system-open-file-through-modal',
  'try-to-rename-this-file',
  'un-maximize-window',
  'update-additional-extensions',
] as const;

export const RENDERER_TO_MAIN_INVOKE_CHANNELS = [
  'export-catalogue-metadata',
  'export-vha2-catalogue',
  'get-system-privacy',
  'import-catalogue-metadata',
  'save-current-vha-file',
  'set-system-privacy',
  'update-source-folder-ignored-subdirectories',
] as const;

export const MAIN_TO_RENDERER_CHANNELS = [
  'all-files-found-in-dir',
  'catalogue-loaded-from-backup',
  'catalogue-open-request-finished',
  'catalogue-read-only-write-blocked',
  'close-window-cancelled',
  'close-window-save-failed',
  'current-vha-file-save-failed',
  'custom-thumbnail-replaced',
  'directory-now-connected',
  'directory-now-disconnected',
  'file-deleted',
  'file-not-found',
  'final-object-returning',
  'folder-scan-failed',
  'folder-scan-cancelled',
  'folder-scan-progress',
  'folder-scan-request-rejected',
  'folder-thumbnail-regeneration-complete',
  'folder-thumbnail-regeneration-failed',
  'folder-thumbnail-regeneration-progress',
  'folder-watch-error',
  'import-progress-update',
  'input-folder-chosen',
  'known-source-location-found',
  'legacy-catalogue-duplicated',
  'new-video-meta',
  'number-of-screenshots-deleted',
  'old-folder-reconnected',
  'open-catalogue-from-system',
  'os-dark-mode-change',
  'output-folder-chosen',
  'please-fix-hub-name',
  'please-open-wizard',
  'please-shut-down-ASAP',
  'preferred-video-player-returning',
  'rename-file-response',
  'set-language-based-off-system-locale',
  'settings-returning',
  'show-msg-dialog',
  'single-file-deleted',
  'source-folder-directories-updated',
  'started-watching-this-dir',
  'thumbnail-regeneration-complete',
  'thumbnail-regeneration-failed',
  'thumbnail-replaced',
  'touchBar-to-app',
] as const;

export type ImportStage = 'importingMeta' | 'importingScreenshots' | 'done';
export type RendererToMainChannel = typeof RENDERER_TO_MAIN_CHANNELS[number];
export type RendererToMainInvokeChannel = typeof RENDERER_TO_MAIN_INVOKE_CHANNELS[number];
export type MainToRendererChannel = typeof MAIN_TO_RENDERER_CHANNELS[number];

// Each key below must agree with the corresponding allowlist. The arguments
// describe legitimate callers. The receiving process still validates input.
export interface RendererToMainArgs {
  'add-missing-thumbnails': [images: ImageElement[], extractClips: boolean];
  'app-to-touchBar': [key: SettingsButtonKey | SupportedView | SupportedTrayView];
  'cancel-current-import': [];
  'cancel-source-folder-scan': [sourceIndex: number, sourcePath: string, scope: string];
  'cancel-folder-thumbnail-regeneration': [];
  'cancel-thumbnail-regeneration': [];
  'catalogue-open-request-consumed': [];
  'choose-input': [];
  'choose-output': [];
  'clean-old-thumbnails': [images: ImageElement[]];
  'clear-recent-documents': [];
  'close-window': [settings: SettingsObject, document: FinalObject | null, deliveryRevision: number];
  'configure-source-folder': [sourceIndex: number, root: string, scan: boolean, previews: boolean];
  'delete-video-file': [item: ImageElement, permanently: boolean];
  'drag-video-out-of-electron': [item: ImageElement];
  'just-started': [];
  'load-this-vha-file': [
    filePath: string, document: FinalObject | null, intent: CatalogueOpenIntent, deliveryRevision: number,
  ];
  'maximize-window': [];
  'minimize-window': [];
  'open-in-explorer': [item: ImageElement];
  'open-media-file': [item: ImageElement];
  'open-media-file-at-timestamp': [item: ImageElement, seconds: number];
  'please-create-playlist': [items: ImageElement[]];
  'please-open-url': [url: string];
  'reconnect-this-folder': [sourceIndex: number];
  'regenerate-folder-thumbnails': [
    requestId: number, sourceIndex: number, scope: string, cataloguePath: string, items: readonly ImageElement[],
  ];
  'regenerate-thumbnails': [item: ImageElement];
  'renderer-startup-complete': [];
  'replace-thumbnail': [path: string, item: ImageElement];
  'rescan-source-folder-scope': [sourceIndex: number, scope: string, previews: boolean];
  'select-default-video-player': [];
  'set-app-icon-theme': [theme: 'light' | 'dark'];
  'start-the-import': [wizard: WizardOptions, document: FinalObject | null, deliveryRevision: number];
  'start-watching-folder': [sourceIndex: number, root: string, persistent: boolean, previews: boolean];
  'stop-watching-folder': [sourceIndex: number];
  'system-messages-updated': [language: SupportedLanguage];
  'system-open-file-through-modal': [];
  'try-to-rename-this-file': [item: ImageElement, name: string, index: number];
  'un-maximize-window': [];
  'update-additional-extensions': [extensions: string];
}

export interface RendererToMainInvokeArgs {
  'export-catalogue-metadata': [document: CatalogueMetadataDocument];
  'export-vha2-catalogue': [document: FinalObject];
  'get-system-privacy': [];
  'import-catalogue-metadata': [];
  'save-current-vha-file': [document: FinalObject, deliveryRevision: number];
  'set-system-privacy': [key: SystemPrivacyKey, enabled: boolean];
  'update-source-folder-ignored-subdirectories': [
    sourceIndex: number, ignoredSubdirectories: string[], postChangeCatalogue: ImageElement[],
  ];
}

type FileResultFailure = { status: 'cancelled' } | { status: 'error'; error: string };

export interface RendererToMainInvokeResults {
  'export-catalogue-metadata': FileResultFailure | { status: 'success'; fileName: string };
  'export-vha2-catalogue': FileResultFailure | { status: 'read-only'; error: string }
    | { status: 'exported'; fileName: string };
  'get-system-privacy': SystemPrivacyState;
  'import-catalogue-metadata': FileResultFailure | { status: 'success'; fileName: string; contents: string };
  'save-current-vha-file': CatalogueSaveResult;
  'set-system-privacy': SystemPrivacyState | null;
  'update-source-folder-ignored-subdirectories':
    | { applied: true; ignoredSubdirectories: string[]; wasWatching: boolean }
    | { applied?: false; status: 'busy' | 'read-only'; error: string };
}

export interface CatalogueLoadedFromBackupDetails {
  openedPath?: string;
  primaryError?: string;
  readOnly?: boolean;
  sourcePath?: string;
}

export interface MainToRendererArgs {
  'all-files-found-in-dir': [
    sourceIndex: number, files: FolderFileSnapshot, root: string, scope: string, directories: string[],
  ];
  'catalogue-loaded-from-backup': [details: CatalogueLoadedFromBackupDetails];
  'catalogue-open-request-finished': [];
  'catalogue-read-only-write-blocked': [channel: RendererToMainChannel | RendererToMainInvokeChannel];
  'close-window-cancelled': [];
  'close-window-save-failed': [message: string];
  'current-vha-file-save-failed': [message: string];
  'custom-thumbnail-replaced': [fileHash: string];
  'directory-now-connected': [sourceIndex: number, root: string, watching?: boolean];
  'directory-now-disconnected': [sourceIndex: number, root: string];
  'file-deleted': [item: ImageElement];
  'file-not-found': [];
  'final-object-returning': [
    document: FinalObject, path: string, outputFolder: string, normalized: boolean,
    accessMode: CatalogueAccessMode, deliveryRevision: number,
  ];
  'folder-scan-failed': [sourceIndex: number, message: string, scope: string];
  'folder-scan-cancelled': [sourceIndex: number, root: string, scope: string];
  'folder-scan-progress': [progress: SourceFolderScanProgress];
  'folder-scan-request-rejected': [sourceIndex: number, message: string];
  'folder-thumbnail-regeneration-complete': [
    requestId: number, sourceIndex: number, result: FolderThumbnailRegenerationResult,
  ];
  'folder-thumbnail-regeneration-failed': [requestId: number, sourceIndex: number];
  'folder-thumbnail-regeneration-progress': [
    requestId: number, sourceIndex: number, progress: FolderThumbnailRegenerationProgress,
  ];
  'folder-watch-error': [sourceIndex: number, message: string];
  'import-progress-update': [current: number, total: number, stage: ImportStage];
  'input-folder-chosen': [path: string];
  'known-source-location-found': [sourceIndex: number, path: string, root: string];
  'legacy-catalogue-duplicated': [fileName: string];
  'new-video-meta': [item: ImageElement, root: string | undefined, deliveryRevision: number];
  'number-of-screenshots-deleted': [total: number];
  'old-folder-reconnected': [sourceIndex: number, root: string, previousRoot: string, cataloguePath: string];
  'open-catalogue-from-system': [path: string];
  'os-dark-mode-change': [theme: string];
  'output-folder-chosen': [path: string];
  'please-fix-hub-name': [];
  'please-open-wizard': [firstRun: boolean, failedPath?: string];
  'please-shut-down-ASAP': [];
  'preferred-video-player-returning': [path: string];
  'rename-file-response': [index: number, success: boolean, name: string, oldName: string, error?: string];
  'set-language-based-off-system-locale': [locale: string, deliveryRevision: number];
  'settings-returning': [settings: SavedSettings, locale: string, pendingOpen: boolean, deliveryRevision: number];
  'show-msg-dialog': [title: string, content: string, details: string];
  'single-file-deleted': [sourceIndex: number, partialPath: string];
  'source-folder-directories-updated': [sourceIndex: number, directories: string[]];
  'started-watching-this-dir': [sourceIndex: number, scope: string];
  'thumbnail-regeneration-complete': [hash: string, screenshotCount: number];
  'thumbnail-regeneration-failed': [hash: string, reason?: string, coreStatus?: ThumbnailCoreStatus];
  'thumbnail-replaced': [];
  'touchBar-to-app': [key: SettingsButtonKey | SupportedView];
}

export type RendererEventListener<C extends MainToRendererChannel> = (...args: MainToRendererArgs[C]) => void;

export interface TheatrumIpcBridge {
  send<C extends RendererToMainChannel>(channel: C, ...args: RendererToMainArgs[C]): void;
  invoke<C extends RendererToMainInvokeChannel>(channel: C, ...args: RendererToMainInvokeArgs[C]): Promise<unknown>;
  on<C extends MainToRendererChannel>(channel: C, listener: RendererEventListener<C>): () => void;
}

export interface TheatrumElectronBridge {
  clipboard: {
    writeText(text: string): Promise<boolean>;
  };
  files: {
    getPathForFile(file: File): string;
  };
  ipc: TheatrumIpcBridge;
  isElectron: true;
  platform: string;
  webFrame: {
    clearCache(): void;
    setZoomFactor(factor: number): void;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPrivacyState(value: unknown): value is SystemPrivacyState {
  return isRecord(value)
    && typeof value.systemRecentDocuments === 'boolean'
    && typeof value.systemThumbnailFallback === 'boolean'
    && (value.unsaved === null || value.unsaved === 'systemRecentDocuments'
      || value.unsaved === 'systemThumbnailFallback');
}

// Even an allowlisted invoke can receive a malformed reply. In particular, a
// failed save must not acknowledge pending edits or let a deferred close proceed.
export function isRendererInvokeResult<C extends RendererToMainInvokeChannel>(
  channel: C, value: unknown,
): value is RendererToMainInvokeResults[C] {
  if (channel === 'get-system-privacy' || channel === 'set-system-privacy') {
    return (channel === 'set-system-privacy' && value === null) || isPrivacyState(value);
  }
  if (!isRecord(value)) {
    return false;
  }
  const blocked = (value.status === 'busy' || value.status === 'read-only') && typeof value.error === 'string';
  const failed = value.status === 'error' && typeof value.error === 'string';
  switch (channel) {
    case 'save-current-vha-file':
      return (value.status === 'saved' && value.error === undefined) || blocked || failed;
    case 'update-source-folder-ignored-subdirectories':
      return (blocked && (value.applied === undefined || value.applied === false))
        || (value.applied === true && value.status === undefined && typeof value.wasWatching === 'boolean'
          && Array.isArray(value.ignoredSubdirectories)
          && value.ignoredSubdirectories.every(entry => typeof entry === 'string'));
    case 'export-vha2-catalogue':
      return value.status === 'cancelled' || failed || (value.status === 'read-only' && blocked)
        || (value.status === 'exported' && typeof value.fileName === 'string');
    case 'export-catalogue-metadata':
    case 'import-catalogue-metadata':
      return value.status === 'cancelled' || failed
        || (value.status === 'success' && typeof value.fileName === 'string'
          && (channel === 'export-catalogue-metadata' || typeof value.contents === 'string'));
    default:
      return false;
  }
}
