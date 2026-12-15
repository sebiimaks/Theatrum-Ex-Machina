import * as path from 'node:path';
import { supportsSystemPrivacy, type SystemPrivacySettings, type SystemPrivacyState } from '../interfaces/system-privacy';
import { readSupportFile } from './application-support';
import { writeJsonAtomically } from './vha-file-persistence';

const filename = 'system-privacy.json';
const defaults: SystemPrivacySettings = { systemRecentDocuments: false, systemThumbnailFallback: false };

function validSettings(value: unknown): value is SystemPrivacySettings {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 2
    && 'systemRecentDocuments' in value && typeof value.systemRecentDocuments === 'boolean'
    && 'systemThumbnailFallback' in value && typeof value.systemThumbnailFallback === 'boolean';
}

/** Independent of renderer-owned settings, legacy migration and catalogue snapshots. */
export class SystemPrivacy {
  private settings: SystemPrivacySettings = defaults;
  private unsaved: SystemPrivacyState['unsaved'] = null;
  private thumbnailGeneration = 0;
  private destination?: string;
  private pending?: Promise<SystemPrivacyState | null>;

  constructor(private readonly platform: string = process.platform) {}

  load(directory: string): void {
    if (!supportsSystemPrivacy(this.platform)) { return; }
    this.destination = path.join(directory, filename);
    const saved = readSupportFile(directory, filename, 1024)?.value;
    this.settings = validSettings(saved) ? saved : defaults;
  }

  recordCatalogue(file: string, addRecentDocument: (file: string) => void): void {
    if (!this.settings.systemRecentDocuments) { return; }
    try {
      addRecentDocument(file);
    } catch {
      console.warn('Could not update system recent documents.');
    }
  }

  // Check at the native call, after all local recovery attempts. Revoking
  // permission also invalidates an outstanding reply, even across re-enabling.
  async requestThumbnail<T>(request: () => Promise<T>): Promise<T> {
    if (!this.settings.systemThumbnailFallback) {
      throw new Error('System thumbnail fallback is off.');
    }
    const generation = this.thumbnailGeneration;
    const thumbnail = await request();
    if (generation !== this.thumbnailGeneration) {
      throw new Error('System thumbnail fallback was disabled.');
    }
    return thumbnail;
  }

  private snapshot(): SystemPrivacyState {
    return { ...this.settings, unsaved: this.unsaved };
  }

  async read(): Promise<SystemPrivacyState> {
    await this.pending;
    return this.snapshot();
  }

  update(key: unknown, enabled: unknown): Promise<SystemPrivacyState | null> {
    if (!this.destination || this.pending || typeof enabled !== 'boolean'
        || (key !== 'systemRecentDocuments' && key !== 'systemThumbnailFallback')) {
      return Promise.resolve(null);
    }
    const next = { ...this.settings, [key]: enabled };
    if (!enabled) {
      this.settings = next;
      if (key === 'systemThumbnailFallback') { this.thumbnailGeneration++; }
    }
    // Grant new access only after the opt-in has been saved successfully.
    this.pending = writeJsonAtomically(this.destination, JSON.stringify(next)).then(() => {
      this.settings = next;
      this.unsaved = null;
      return this.snapshot();
    }, () => {
      if (enabled) { return null; }
      this.unsaved = key;
      return this.snapshot();
    }).finally(() => { this.pending = undefined; });
    return this.pending;
  }
}

export const systemPrivacy = new SystemPrivacy();
