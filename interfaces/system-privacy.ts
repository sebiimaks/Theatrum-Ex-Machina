export interface SystemPrivacySettings {
  systemRecentDocuments: boolean;
  systemThumbnailFallback: boolean;
}

export type SystemPrivacyKey = keyof SystemPrivacySettings;

export interface SystemPrivacyState extends SystemPrivacySettings {
  // A failed opt-out takes effect immediately, even if it needs to be saved again.
  unsaved: SystemPrivacyKey | null;
}

export function supportsSystemPrivacy(platform: string): boolean {
  return platform === 'darwin' || platform === 'win32';
}
