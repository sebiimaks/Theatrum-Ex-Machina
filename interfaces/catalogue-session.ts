/** Renderer and main-process access policy for the currently open catalogue. */
export type CatalogueAccessMode = 'read-only' | 'read-write';

export type CatalogueOpenIntent = CatalogueAccessMode | 'duplicate-scaena';

export type CatalogueSaveResult =
  | { status: 'saved' }
  | { status: 'busy' | 'error' | 'read-only'; error: string };
