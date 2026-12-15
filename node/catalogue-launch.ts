import { fileURLToPath } from 'node:url';
import { isCataloguePickerFilePath } from '../interfaces/catalogue-file';

/**
 * A Linux desktop entry with %U can supply paths, local file URLs or both.
 * Decode only at this boundary. The primary still validates each selected
 * path, canonical target and file type before granting catalogue access.
 */
export function linuxCataloguePaths(args: readonly string[], additionalData?: unknown): string[] {
  const paths = new Set<string>();
  for (const arg of args) {
    let file = arg;
    if (!arg.startsWith('/')) {
      // Reject non-local authorities, relative file: references and ambiguous
      // URLs before the URL parser can silently reinterpret or truncate them.
      if (!/^file:(?:\/\/(?:localhost)?)?\/(?!\/)/i.test(arg)
          || /[?#\\\p{Cc}]/u.test(arg) || arg.trimEnd() !== arg) {
        continue;
      }
      try {
        file = fileURLToPath(arg, { windows: false });
      } catch {
        continue; // One malformed selection must not discard the rest.
      }
    }
    if (!file.startsWith('//') && !file.includes('\0') && isCataloguePickerFilePath(file)) {
      paths.add(file);
    }
  }

  // Electron may reorder second-instance arguments. Use the original order
  // only for selections independently present in this invocation's argv.
  const ordered: string[] = [];
  if (additionalData && typeof additionalData === 'object' && 'catalogueOrder' in additionalData
      && Array.isArray(additionalData.catalogueOrder)) {
    for (const file of additionalData.catalogueOrder) {
      if (paths.delete(file)) {
        ordered.push(file);
      }
    }
  }
  return [...ordered, ...paths];
}
