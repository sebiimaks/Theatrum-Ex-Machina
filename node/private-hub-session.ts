import type { FinalObject } from '../interfaces/final-object.interface';
import { getImageLocations } from '../interfaces/media-locations';
import { readPrivateHubCatalogue, PRIVATE_HUB_MAX_IMAGE_BYTES, type PrivateHubPreviewKind } from './private-hub-catalogue';
import { recoverPrivateHubCatalogueForOpening, type PrivateHubCatalogueRecoveryReview } from './private-catalogue-recovery';
import { readPrivatePreviewSet, resolvePrivatePreviewId } from './private-hub-preview-set';
import { verifyPrivateHubConversion, isPrivateHubConversionCleanupFailure } from './private-hub-conversion';
import { createPrivateHubImageResponse } from './private-hub-image-response';
import { createPrivateHubMediaResponse } from './private-hub-media-response';
import { PRIVATE_HUB_MEDIA_CHUNK_BYTES } from './private-hub-media';
import { generatePrivateHubPreviews, isPrivatePreviewGenerationCleanupFailure } from './private-hub-preview-generation';
import { setPrivateCustomThumbnail } from './private-custom-thumbnail';
import type { PrivatePreviewSet } from './private-hub-preview-set';
import { isPrivatePreviewSource, privatePreviewSourceMatchesLocation, type PrivatePreviewSource, type PrivatePreviewSourceLocation } from './private-preview-source';
import type { PrivateVideoMetadata } from './private-preview-plan';
import { checkPrivateVideoImport, createPrivateImportedVideo, snapshotPrivateVideoImportLocation,
  type PrivateVideoImportResult } from './private-video-import';
import { checkPrivateVideoRefresh, createPrivateRefreshedVideo, snapshotPrivateVideoRefreshUpdate,
  type PrivateVideoRefreshUpdate, type PrivateVideoRefreshResult } from './private-video-refresh';
import { PrivateHubStore, isPrivateHubStoreCleanupFailure } from './private-hub-store';
import { CATALOGUE_FILE_MAX_BYTES, parseVhaJson } from './vha-file-persistence';
import { applyPrivateVideoMetadata, privateVideoRevision, snapshotPrivateVideoMetadataUpdate,
  type PrivateVideoMetadataUpdate, type PrivateVideoMetadataResult } from './private-hub-metadata';
import { applyPrivatePlaybackHistory, snapshotPrivatePlaybackHistoryUpdate,
  type PrivatePlaybackHistoryUpdate, type PrivatePlaybackHistoryResult,
  type PrivatePlaybackHistoryMetric, type PrivatePlaybackHistoryResetResult } from './private-playback-history';
import { isPrivateSourceRelocationReview, type PrivateSourceRelocationReview } from './private-source-relocation';
import { isPrivateSourceAdditionReview, privateSourceRootsOverlap, type PrivateSourceAdditionReview } from './private-source-addition';
import { snapshotPrivateHubProtection, type PrivateHubProtection } from '../interfaces/private-hub-protection';
import { readPrivateHubProtection, writePrivateHubProtection } from './private-hub-protection';
import { snapshotPrivateHubPasswordChange, snapshotPrivateHubPlaintextCopyRequest, snapshotPrivateHubTouchIdEnable } from '../interfaces/private-hub-credentials';

import { exportPrivateHubToPlaintext, isPrivateHubPlaintextExportCleanupFailure } from './private-hub-plaintext-export';

import { isPrivateTouchIdCleanupFailure, type PrivateTouchIdProvider } from './private-touch-id';

const ACTIVATION_RECORD = 'session:activation';
const MAX_PENDING_OPERATIONS = 16;
const MAX_OUTSTANDING_RESPONSES = 16;
const MAX_RESERVED_RESPONSE_BYTES = 128 * 1024 * 1024;
const MAX_CATALOGUE_HASHES = 100_000;
const HASH_PATTERN = /^[a-zA-Z0-9_-]{1,200}$/;

export type PrivateHubSessionState = 'idle' | 'locked' | 'unlocking' | 'unlocked';
export type PrivateHubLockReason = 'explicit' | 'closed' | 'shutdown' | 'storage-error' | 'storage-lock-lost' | 'unlock-failed';
export interface PrivateHubSessionStatus {
  state: PrivateHubSessionState;
  generation: number;
}
export interface PrivateHubCatalogueRecoveryLifetime {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}
export interface PrivateHubSessionOptions {
  /** Main-owned native provider. Never supplied by a renderer. */
  touchId?: PrivateTouchIdProvider;
  /**
   * Main-only reviewed recovery, offered only to password-opened, activated hubs.
   * Runs inside the storage queue: revoke synchronously if needed, but never
   * await this session's lock/close or queued storage APIs from the callback.
   */
  confirmCatalogueRecovery?: (
    review: Readonly<PrivateHubCatalogueRecoveryReview>, lifetime: Readonly<PrivateHubCatalogueRecoveryLifetime>,
  ) => Promise<boolean>;
  /** Classify native teardown uncertainty. Missing/throwing classifiers fail closed. */
  isCatalogueRecoveryCleanupFailure?: (error: unknown) => boolean;
  /** Revoke main/renderer authority synchronously. Keys are already wiped when this runs. */
  onLock?: (reason: PrivateHubLockReason, revokedGeneration: number) => void;
}
export interface PrivateHubPreviewResponseOptions {
  /** Additional main-owned catalogue authority, rechecked throughout streaming. */
  isAuthorized?: () => boolean;
}
export interface PrivateHubSessionPreviewGenerationOptions {
  /** Main-owned cancellation, never a source path or an arbitrary encoder plan. */
  signal?: AbortSignal;
}

function unavailable(): Error { return new Error('The private hub session is unavailable.'); }
const catalogueRecoveryCancellations = new WeakSet<Error>();
function catalogueRecoveryCancelled(): Error {
  const error = new Error('Private hub catalogue recovery was cancelled.');
  catalogueRecoveryCancellations.add(error);
  return error;
}
/** Main-only cancellation identity; never inferred from a message or renderer value. */
export function isPrivateHubCatalogueRecoveryCancelled(error: unknown): error is Error {
  return error instanceof Error && catalogueRecoveryCancellations.has(error);
}

function catalogueHashes(catalogue: FinalObject): Set<string> {
  const hashes = new Set<string>();
  for (const image of catalogue.images) {
    if (image.deleted === true || image.cleanName === '*FOLDER*') { continue; }
    if (typeof image.hash !== 'string' || !HASH_PATTERN.test(image.hash)) { throw unavailable(); }
    hashes.add(image.hash);
    if (hashes.size > MAX_CATALOGUE_HASHES) { throw unavailable(); }
  }
  return hashes;
}

function validateActivation(bytes: Buffer, hubId: string): void {
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) { throw unavailable(); }
  const marker = value as Record<string, unknown>;
  if (Object.keys(marker).sort().join(',') !== 'format,hubId,version'
    || marker.format !== 'theatrum-private-hub-activation' || marker.version !== 1 || marker.hubId !== hubId) {
    throw unavailable();
  }
}

/**
 * Main-process authority only: no raw store/key accessor and no plaintext fallback.
 * A locked session retains its private identity until an explicit, drained close().
 */
export class PrivateHubSession {
  readonly #options: PrivateHubSessionOptions;
  #state: PrivateHubSessionState = 'idle';
  #generation = 0;
  #store: PrivateHubStore | undefined;
  #hashes = new Set<string>();
  #opening: Promise<void> | undefined;
  #unlockController: AbortController | undefined;
  #draining: Promise<void> | undefined;
  #revocationCompletion: {
    promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void;
  } | undefined;
  #queue: Promise<void> = Promise.resolve();
  #pendingOperations = 0;
  #pendingWriteBytes = 0;
  readonly #pendingWrites = new Set<Buffer>();
  #reservedResponseBytes = 0;
  readonly #responseReservations = new Set<() => void>();
  #previewJob: Promise<void> | undefined;
  #previewController: AbortController | undefined;
  #previewCleanupFailure: Error | undefined;
  #protectionSaving = false;
  #passwordChanging = false;
  #touchIdController: AbortController | undefined;
  #touchIdCleanupFailure: Error | undefined;
  #plaintextCopying = false;
  #plaintextCopyController: AbortController | undefined;
  #plaintextCopyCleanupFailure: Error | undefined;
  #conversionCleanupFailure: Error | undefined;
  #storeCleanupFailure: Error | undefined;
  #recoveryCleanupFailure: Error | undefined;

  constructor(options: PrivateHubSessionOptions = {}) { this.#options = { ...options }; }

  get status(): PrivateHubSessionStatus { return { state: this.#state, generation: this.#generation }; }

  isCurrent(generation: number): boolean {
    return Number.isSafeInteger(generation) && generation === this.#generation
      && this.#state === 'unlocked' && !!this.#store && !this.#store.locked;
  }

  /** Main-only lifecycle signal. Lock and lost storage ownership revoke it synchronously. */
  revocationSignal(generation: number): AbortSignal {
    return this.assertCurrent(generation).lockSignal;
  }

  /**
   * Main-only completion captured while this generation is current. Resolves only
   * after its first revocation has drained storage and session work; cleanup
   * failures reject it. Capturing this promise does not initiate locking.
   */
  revocationDrained(generation: number): Promise<void> {
    this.assertCurrent(generation);
    if (!this.#revocationCompletion) {
      let resolve!: () => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
      // A main-process owner may not attach its cleanup wait until synchronous
      // revocation runs. Keep a late observer safe without changing its result.
      void promise.catch(() => undefined);
      this.#revocationCompletion = { promise, resolve, reject };
    }
    return this.#revocationCompletion.promise;
  }

  unlock(directory: string, password: string): Promise<{ generation: number; catalogue: FinalObject }> {
    return this.beginUnlock(directory, password, false);
  }

  unlockWithTouchId(directory: string): Promise<{ generation: number; catalogue: FinalObject }> {
    if (!this.#options.touchId) { return Promise.reject(unavailable()); }
    return this.beginUnlock(directory, '', true);
  }

  private beginUnlock(directory: string, password: string, touchId: boolean): Promise<{ generation: number; catalogue: FinalObject }> {
    if (this.#recoveryCleanupFailure || this.#storeCleanupFailure || this.#conversionCleanupFailure || this.#touchIdCleanupFailure || this.#plaintextCopyCleanupFailure || this.#previewCleanupFailure || this.#opening || this.#draining || this.#state === 'unlocked' || this.#state === 'unlocking') {
      return Promise.reject(unavailable());
    }
    this.#state = 'unlocking';
    const generation = ++this.#generation;
    const controller = new AbortController();
    this.#unlockController = controller;
    // The coordinator never retains the password in a field, queue, status, or callback.
    let recoveryCancelled = false;
    const opened = this.open(directory, password, generation, touchId, controller.signal,
      () => { recoveryCancelled = true; });
    password = '';
    const opening = opened.then(() => undefined, () => undefined);
    this.#opening = opening;
    void opening.then(() => {
      if (this.#opening === opening) { this.#opening = undefined; }
      if (this.#unlockController === controller) { this.#unlockController = undefined; }
    });
    let cancel: () => void;
    const cancelled = new Promise<never>((_resolve, reject) => {
      cancel = () => { if (!recoveryCancelled) { reject(unavailable()); } };
      controller.signal.addEventListener('abort', cancel, { once: true });
    });
    return Promise.race([opened, cancelled]).finally(() => controller.signal.removeEventListener('abort', cancel)).then(catalogue => {
      this.assertCurrent(generation);
      return { generation, catalogue };
    });
  }

  private async open(
    directory: string, password: string, generation: number, touchId: boolean, signal: AbortSignal,
    onRecoveryCancelled: () => void,
  ): Promise<FinalObject> {
    let store: PrivateHubStore | undefined;
    try {
      const pending = touchId ? PrivateHubStore.openWithTouchId(directory, this.#options.touchId!, signal)
        : PrivateHubStore.open(directory, password);
      password = '';
      store = await pending;
      this.assertOpening(generation, store);
      this.#store = store;
      const owned = store;
      store.lockSignal.addEventListener('abort', () => {
        if (this.#store === owned) { void this.lock('storage-lock-lost').catch(() => undefined); }
      }, { once: true });
      const alreadyActivated = await this.ensureActivated(store, generation);
      this.assertOpening(generation, store);
      let catalogue: FinalObject | undefined;
      if (!touchId && alreadyActivated && this.#options.confirmCatalogueRecovery) {
        // Let the storage transaction discriminate damaged bytes from I/O and
        // cleanup failures. Catching a failed ordinary read and retrying here
        // could hide an earlier uncertain descriptor close or lease failure.
        let revoked = false;
        const isCurrent = (): boolean => {
          if (revoked) { return false; }
          revoked = signal.aborted || this.#generation !== generation || this.#state !== 'unlocking' || owned.locked;
          return !revoked;
        };
        const lifetime = Object.freeze({ signal, isCurrent });
        const recovered = await recoverPrivateHubCatalogueForOpening(store, { isCurrent, confirm: async review => {
          if (!isCurrent()) { throw unavailable(); }
          let confirmed: boolean;
          try { confirmed = await this.#options.confirmCatalogueRecovery!(review, lifetime); }
          catch (error) {
            // The adapter deliberately sanitizes callback errors. Remember
            // trusted native cleanup uncertainty before that boundary, so a
            // late callback cannot let close() restore ordinary admission.
            let uncertain = true;
            try { uncertain = this.#options.isCatalogueRecoveryCleanupFailure?.(error) !== false; }
            catch { /* A failed classifier cannot prove native teardown completed. */ }
            if (uncertain) { this.#recoveryCleanupFailure ??= error instanceof Error ? error : unavailable(); }
            throw error;
          }
          if (!isCurrent()) { throw unavailable(); }
          return confirmed === true;
        } });
        if (recovered.outcome === 'cancelled') {
          // The reviewed callback has drained. Let open() finish disposing the
          // store before exposing clean cancellation, instead of the generic
          // immediate-abort result used for external revocation.
          onRecoveryCancelled();
          throw catalogueRecoveryCancelled();
        }
        this.assertOpening(generation, store);
        if (recovered.outcome === 'not-needed') { catalogue = recovered.catalogue; }
      }
      catalogue ??= await readPrivateHubCatalogue(store);
      this.assertOpening(generation, store);
      this.#hashes = catalogueHashes(catalogue);
      this.#state = 'unlocked';
      return catalogue;
    } catch (error) {
      // First activation can be cancelled before verification's iterator has
      // drained. Keep its branded uncertainty after the public unlock rejects,
      // including when closure later settles, so outer disposal cannot resume.
      if (isPrivateHubStoreCleanupFailure(error)) { this.#storeCleanupFailure ??= error; }
      if (isPrivateHubConversionCleanupFailure(error)) { this.#conversionCleanupFailure = error; }
      if (isPrivateTouchIdCleanupFailure(error)) { this.#touchIdCleanupFailure = error; }
      if (this.#generation === generation) { void this.lock('unlock-failed').catch(() => undefined); }
      // Also dispose a late successful open which was never adopted by this session.
      try { await store?.lock(); }
      catch (error) {
        // A late store may never have been adopted or observed by lock(). Keep
        // its cleanup evidence without exposing filesystem details to the UI.
        if (isPrivateHubStoreCleanupFailure(error)) { this.#storeCleanupFailure ??= error; }
      }
      if (isPrivateHubCatalogueRecoveryCancelled(error) && !this.#recoveryCleanupFailure
        && !this.#storeCleanupFailure && !this.#conversionCleanupFailure && !this.#touchIdCleanupFailure) { throw error; }
      throw unavailable();
    } finally { password = ''; }
  }

  private assertOpening(generation: number, store: PrivateHubStore): void {
    if (this.#generation !== generation || this.#state !== 'unlocking' || store.locked) { throw unavailable(); }
  }

  private async ensureActivated(store: PrivateHubStore, generation: number): Promise<boolean> {
    let bytes: Buffer;
    let alreadyActivated = true;
    try { bytes = await store.readRecord(ACTIVATION_RECORD, 512); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
      alreadyActivated = false;
      this.assertOpening(generation, store);
      await verifyPrivateHubConversion(store);
      this.assertOpening(generation, store);
      const marker = Buffer.from(JSON.stringify({ format: 'theatrum-private-hub-activation', version: 1, hubId: store.hubId }));
      try { await store.writeNewRecord(ACTIVATION_RECORD, marker); }
      finally { marker.fill(0); }
      this.assertOpening(generation, store);
      bytes = await store.readRecord(ACTIVATION_RECORD, 512);
    }
    try { this.assertOpening(generation, store); validateActivation(bytes, store.hubId); return alreadyActivated; }
    finally { bytes.fill(0); }
  }

  /** Invalidation, queued-buffer wiping, key wiping, and the revoke hook happen before the first await. */
  lock(reason: PrivateHubLockReason = 'explicit'): Promise<void> {
    // Detach before any abort callback can reenter lock. Nested lock calls must
    // never settle this generation from their smaller, already-revoked scope.
    const completion = this.#revocationCompletion;
    this.#revocationCompletion = undefined;
    const notify = this.#state === 'unlocked' || this.#state === 'unlocking';
    const revokedGeneration = this.#generation++;
    if (this.#state !== 'idle') { this.#state = 'locked'; }
    const store = this.#store;
    this.#store = undefined;
    this.#hashes.clear();
    this.#previewController?.abort();
    this.#plaintextCopyController?.abort();
    this.#touchIdController?.abort();
    for (const bytes of this.#pendingWrites) { bytes.fill(0); }
    let storeDrained: Promise<void> | undefined;
    try { storeDrained = store?.lock(); }
    catch (error) { storeDrained = Promise.reject(error); }
    // Store locking first synchronously wipes helper-owned image/chunk buffers.
    for (const release of this.#responseReservations) { release(); }
    this.#unlockController?.abort();
    const draining = Promise.allSettled([this.#draining, this.#opening, this.#queue, this.#previewJob, storeDrained]).then(results => {
      for (const result of results) {
        if (result.status === 'rejected' && isPrivateHubStoreCleanupFailure(result.reason)) {
          this.#storeCleanupFailure ??= result.reason;
        }
      }
      if (this.#recoveryCleanupFailure) { throw this.#recoveryCleanupFailure; }
      if (this.#storeCleanupFailure) { throw this.#storeCleanupFailure; }
      if (this.#conversionCleanupFailure) { throw this.#conversionCleanupFailure; }
      if (this.#touchIdCleanupFailure) { throw this.#touchIdCleanupFailure; }
      if (this.#plaintextCopyCleanupFailure) { throw this.#plaintextCopyCleanupFailure; }
      if (this.#previewCleanupFailure) { throw this.#previewCleanupFailure; }
      const failed = results.find(result => result.status === 'rejected');
      if (failed?.status === 'rejected') { throw failed.reason; }
    });
    this.#draining = draining;
    const cleanup = (): void => { if (this.#draining === draining) { this.#draining = undefined; } };
    void draining.then(cleanup, cleanup);
    if (completion) { void draining.then(completion.resolve, completion.reject); }
    if (notify) {
      try {
        // A rejected async observer or thrown UI cleanup must never bypass key wiping.
        const result = this.#options.onLock?.(reason, revokedGeneration);
        void Promise.resolve(result).catch(() => undefined);
      } catch { /* notification only; authority is already revoked */ }
    }
    return draining;
  }

  /** Deliberate switch away from private storage. Never infer this transition from an error. */
  async close(): Promise<void> {
    const draining = this.lock('closed');
    const generation = this.#generation;
    await draining;
    if (this.#generation !== generation) { throw unavailable(); }
    this.#state = 'idle';
  }

  private assertCurrent(generation: number): PrivateHubStore {
    if (!this.isCurrent(generation)) { throw unavailable(); }
    return this.#store!;
  }

  private enqueue<T>(generation: number, operation: (store: PrivateHubStore) => Promise<T>, discard?: (result: T) => void): Promise<T> {
    this.assertCurrent(generation);
    if (this.#pendingOperations >= MAX_PENDING_OPERATIONS) { throw unavailable(); }
    this.#pendingOperations++;
    const next = this.#queue.then(async () => {
      const result = await operation(this.assertCurrent(generation));
      try { this.assertCurrent(generation); return result; }
      catch (error) { discard?.(result); throw error; }
    }).finally(() => { this.#pendingOperations--; });
    // Do not retain a catalogue or response in the queue tail.
    this.#queue = next.then(() => undefined, () => undefined);
    return next;
  }

  async readCatalogue(generation: number): Promise<FinalObject> {
    try {
      const catalogue = await this.enqueue(generation, async store => {
        try { return await readPrivateHubCatalogue(store); }
        catch {
          if (this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
          throw unavailable();
        }
      });
      this.assertCurrent(generation);
      return catalogue;
    }
    catch { throw unavailable(); }
  }

  async readProtection(generation: number): Promise<PrivateHubProtection> {
    try {
      const settings = await this.enqueue(generation, async store => {
        try { return await readPrivateHubProtection(store); }
        catch {
          if (this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
          throw unavailable();
        }
      });
      this.assertCurrent(generation);
      return settings;
    } catch { throw unavailable(); }
  }

  async updateProtection(generation: number, value: PrivateHubProtection, isCurrent: () => boolean): Promise<PrivateHubProtection> {
    let admitted = false;
    let revoked = false;
    const current = (): boolean => {
      if (revoked) { return false; }
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true || !this.isCurrent(generation)) {
          revoked = true;
        }
      } catch { revoked = true; }
      return !revoked;
    };
    try {
      const snapshot = snapshotPrivateHubProtection(value);
      if (!snapshot || !current() || this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying) { throw unavailable(); }
      this.#protectionSaving = true;
      admitted = true;
      const result = await this.enqueue(generation, async store => {
        if (!current()) { throw unavailable(); }
        try { return await writePrivateHubProtection(store, snapshot, current); }
        catch {
          if (current()) { void this.lock('storage-error').catch(() => undefined); }
          throw unavailable();
        }
      });
      if (!current()) { throw unavailable(); }
      return result;
    } catch { throw unavailable(); }
    finally { if (admitted) { this.#protectionSaving = false; } }
  }

  /** Reauthenticate and replace only the key envelope. The owning browser locks after success. */
  async changePassword(generation: number, value: unknown, isCurrent: () => boolean): Promise<'changed' | 'incorrect-password'> {
    const work = this.replacePassword(generation, value, isCurrent);
    value = undefined;
    const result = await work;
    if (result !== 'changed' && result !== 'incorrect-password') { throw unavailable(); }
    return result;
  }

  /** Publish an authenticated interrupted key envelope only after native confirmation. */
  async resumePasswordChange(generation: number, value: unknown, isCurrent: () => boolean, confirm: () => Promise<boolean>):
  Promise<'changed' | 'incorrect-password' | 'not-found' | 'cancelled'> {
    if (typeof confirm !== 'function') { throw unavailable(); }
    const work = this.replacePassword(generation, value, isCurrent, confirm);
    value = undefined;
    return work;
  }

  private async replacePassword(generation: number, value: unknown, isCurrent: () => boolean, confirm?: () => Promise<boolean>):
  Promise<'changed' | 'incorrect-password' | 'not-found' | 'cancelled'> {
    let admitted = false;
    let revoked = false;
    const credentials: Buffer[] = [];
    const current = (): boolean => {
      if (revoked) { return false; }
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true || !this.isCurrent(generation)) {
          revoked = true;
        }
      } catch { revoked = true; }
      return !revoked;
    };
    try {
      const snapshot = snapshotPrivateHubPasswordChange(value);
      value = undefined;
      if (!snapshot) { throw unavailable(); }
      try {
        if (!current() || this.#plaintextCopying || this.#passwordChanging || this.#protectionSaving || this.#previewJob || this.#pendingWrites.size) {
          throw unavailable();
        }
        this.#passwordChanging = true;
        admitted = true;
        for (const password of [snapshot.currentPassword, snapshot.newPassword]) {
          const bytes = Buffer.from(password, 'utf8');
          credentials.push(bytes);
          this.#pendingWrites.add(bytes);
          this.#pendingWriteBytes += bytes.length;
        }
      } finally { snapshot.currentPassword = ''; snapshot.newPassword = ''; }
      const result = await this.enqueue(generation, async store => {
        if (!current()) { throw unavailable(); }
        try {
          const changing = confirm
            ? store.resumePasswordChange(credentials[0].toString('utf8'), credentials[1].toString('utf8'), current, async () => {
              if (!current()) { throw unavailable(); }
              const accepted = await confirm();
              if (!current()) { throw unavailable(); }
              return accepted === true;
            }, this.#options.touchId)
            : store.changePassword(credentials[0].toString('utf8'), credentials[1].toString('utf8'), current, this.#options.touchId);
          for (const bytes of credentials) { bytes.fill(0); }
          return await changing;
        } catch (error) {
          if (isPrivateTouchIdCleanupFailure(error)) { this.#touchIdCleanupFailure = error; }
          if (current()) { void this.lock('storage-error').catch(() => undefined); }
          throw unavailable();
        }
      });
      if (!current()) { throw unavailable(); }
      return result;
    } catch { throw unavailable(); }
    finally {
      value = undefined;
      for (const bytes of credentials) {
        bytes.fill(0);
        if (this.#pendingWrites.delete(bytes)) { this.#pendingWriteBytes -= bytes.length; }
      }
      if (admitted) { this.#passwordChanging = false; }
    }
  }

  async touchIdStatus(generation: number, signal: AbortSignal): Promise<'enabled' | 'disabled' | 'unavailable'> {
    const provider = this.#options.touchId;
    if (!provider || !(signal instanceof AbortSignal) || signal.aborted) { return 'unavailable'; }
    try {
      const state = await this.enqueue(generation, store => store.touchIdStatus(provider, signal));
      return signal.aborted ? 'unavailable' : state;
    } catch (error) {
      if (isPrivateTouchIdCleanupFailure(error)) {
        this.#touchIdCleanupFailure = error;
        void this.lock('storage-error').catch(() => undefined);
        throw error;
      }
      return 'unavailable';
    }
  }

  enableTouchId(generation: number, value: unknown, isCurrent: () => boolean, signal: AbortSignal): Promise<'enabled' | 'incorrect-password' | 'cancelled' | 'unavailable'> {
    return this.changeTouchId(generation, value, isCurrent, signal, true) as Promise<'enabled' | 'incorrect-password' | 'cancelled' | 'unavailable'>;
  }

  disableTouchId(generation: number, isCurrent: () => boolean, signal: AbortSignal): Promise<'disabled' | 'unavailable'> {
    return this.changeTouchId(generation, undefined, isCurrent, signal, false) as Promise<'disabled' | 'unavailable'>;
  }

  private async changeTouchId(
    generation: number, value: unknown, isCurrent: () => boolean, signal: AbortSignal, enable: boolean,
  ): Promise<'enabled' | 'disabled' | 'incorrect-password' | 'cancelled' | 'unavailable'> {
    const provider = this.#options.touchId;
    const controller = new AbortController();
    const abort = (): void => { controller.abort(); };
    let admitted = false;
    let revoked = false;
    let credential: Buffer | undefined;
    const current = (): boolean => {
      if (revoked) { return false; }
      try {
        if (controller.signal.aborted || !this.isCurrent(generation) || isCurrent() !== true
          || !this.isCurrent(generation) || controller.signal.aborted) { revoked = true; }
      } catch { revoked = true; }
      return !revoked;
    };
    try {
      const snapshot = enable ? snapshotPrivateHubTouchIdEnable(value) : undefined;
      value = undefined;
      try {
        if (!provider || !(signal instanceof AbortSignal) || (enable && !snapshot)) { throw unavailable(); }
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) { abort(); }
        if (!current() || this.#plaintextCopying || this.#passwordChanging || this.#protectionSaving
          || this.#previewJob || this.#pendingWrites.size) { throw unavailable(); }
        this.#passwordChanging = true;
        this.#touchIdController = controller;
        admitted = true;
        if (snapshot) {
          credential = Buffer.from(snapshot.password, 'utf8');
          this.#pendingWrites.add(credential);
          this.#pendingWriteBytes += credential.length;
        }
      } finally { if (snapshot) { snapshot.password = ''; } }
      const result = await this.enqueue(generation, async store => {
        if (!current()) { throw unavailable(); }
        try {
          const work = enable
            ? store.enableTouchId(credential!.toString('utf8'), provider, current, controller.signal)
            : store.disableTouchId(provider, current, controller.signal);
          credential?.fill(0);
          return await work;
        } catch (error) {
          if (isPrivateTouchIdCleanupFailure(error)) {
            this.#touchIdCleanupFailure = error;
            void this.lock('storage-error').catch(() => undefined);
            throw error;
          }
          throw unavailable();
        }
      });
      if (!current()) { throw unavailable(); }
      return result;
    } finally {
      value = undefined;
      credential?.fill(0);
      if (credential && this.#pendingWrites.delete(credential)) { this.#pendingWriteBytes -= credential.length; }
      signal?.removeEventListener('abort', abort);
      if (admitted) {
        this.#passwordChanging = false;
        if (this.#touchIdController === controller) { this.#touchIdController = undefined; }
      }
    }
  }

  /** Deliberate plaintext export. Authentication finishes before the native destination picker. */
  async createUnprotectedCopy(
    generation: number, value: unknown, isCurrent: () => boolean,
    options: { chooseDestination: () => Promise<string | undefined>; signal: AbortSignal },
  ): Promise<'copied' | 'incorrect-password' | 'cancelled' | 'failed'> {
    let admitted = false;
    let revoked = false;
    let credential: Buffer | undefined;
    const controller = new AbortController();
    const signal = options?.signal;
    const chooseDestination = options?.chooseDestination;
    const abort = (): void => { controller.abort(); };
    const current = (): boolean => {
      if (revoked) { return false; }
      try {
        if (controller.signal.aborted || !this.isCurrent(generation) || typeof isCurrent !== 'function'
          || isCurrent() !== true || !this.isCurrent(generation) || controller.signal.aborted) { revoked = true; }
      } catch { revoked = true; }
      return !revoked;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    try {
      const snapshot = snapshotPrivateHubPlaintextCopyRequest(value);
      value = undefined;
      if (!snapshot) { throw unavailable(); }
      try {
        if (!(signal instanceof AbortSignal) || typeof chooseDestination !== 'function') { throw unavailable(); }
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) { abort(); }
        if (!current() || this.#plaintextCopying || this.#passwordChanging || this.#protectionSaving
          || this.#previewJob || this.#pendingWrites.size) { throw unavailable(); }
        this.#plaintextCopying = true;
        this.#plaintextCopyController = controller;
        admitted = true;
        credential = Buffer.from(snapshot.password, 'utf8');
        this.#pendingWrites.add(credential);
        this.#pendingWriteBytes += credential.length;
      } finally { snapshot.password = ''; }
      const result = await this.enqueue(generation, async store => {
        check();
        let authenticated: boolean;
        try {
          const verifying = store.verifyPassword(credential.toString('utf8'), current);
          credential.fill(0);
          authenticated = await verifying;
        } catch {
          if (current()) { void this.lock('storage-error').catch(() => undefined); }
          throw unavailable();
        }
        check();
        if (!authenticated) { return 'incorrect-password' as const; }
        const destinationDirectory = await chooseDestination();
        check();
        if (destinationDirectory === undefined) { return 'cancelled' as const; }
        if (typeof destinationDirectory !== 'string') { return 'failed' as const; }
        await exportPrivateHubToPlaintext(store, {
          destinationDirectory, signal: controller.signal,
          assertSourceQuiescent: () => { check(); if (!this.#plaintextCopying) { throw unavailable(); } },
        });
        check();
        return 'copied' as const;
      });
      check();
      return result;
    } catch (error) {
      if (isPrivateHubPlaintextExportCleanupFailure(error)) {
        this.#plaintextCopyCleanupFailure = error;
        void this.lock('storage-error').catch(() => undefined);
        throw error;
      }
      if (!admitted || !this.isCurrent(generation)) { throw unavailable(); }
      if (controller.signal.aborted) { return 'cancelled'; }
      check();
      return 'failed';
    } finally {
      value = undefined;
      if (signal instanceof AbortSignal) { signal.removeEventListener('abort', abort); }
      credential?.fill(0);
      if (credential && this.#pendingWrites.delete(credential)) { this.#pendingWriteBytes -= credential.length; }
      if (admitted) {
        this.#plaintextCopying = false;
        if (this.#plaintextCopyController === controller) { this.#plaintextCopyController = undefined; }
      }
    }
  }

  async writeCatalogue(generation: number, catalogue: FinalObject): Promise<void> {
    let bytes: Buffer | undefined;
    let admitted = false;
    try {
      this.assertCurrent(generation);
      // Freeze persisted source authority/settings for the duration of an
      // admitted generation. Reads and preview responses remain available.
      if (this.#previewJob || this.#passwordChanging || this.#plaintextCopying) { throw unavailable(); }
      const json = JSON.stringify(catalogue);
      if (typeof json !== 'string' || Buffer.byteLength(json) + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { throw unavailable(); }
      const hashes = catalogueHashes(parseVhaJson(json));
      bytes = Buffer.from(json);
      this.#pendingWriteBytes += bytes.length;
      this.#pendingWrites.add(bytes);
      admitted = true;
      const snapshot = bytes;
      await this.enqueue(generation, async store => {
        try {
          const writing = store.writeRecord('catalogue', snapshot);
          snapshot.fill(0);
          await writing;
          this.assertCurrent(generation);
          this.#hashes = hashes;
        } catch {
          if (this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
          throw unavailable();
        }
      });
      this.assertCurrent(generation);
    } catch { throw unavailable(); }
    finally {
      bytes?.fill(0);
      if (bytes && admitted) { this.#pendingWriteBytes -= bytes.length; this.#pendingWrites.delete(bytes); }
    }
  }

  /** One policy-checked history transaction for a main-owned playback acknowledgement. */
  async recordVideoPlayback(
    generation: number, value: PrivatePlaybackHistoryUpdate, isCurrent: () => boolean,
  ): Promise<PrivatePlaybackHistoryResult> {
    let requestBytes: Buffer | undefined;
    let outputBytes: Buffer | undefined;
    let revoked = false;
    let checking = false;
    let writing = false;
    const current = (): boolean => {
      if (revoked || checking) { return false; }
      checking = true;
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true || !this.isCurrent(generation)) {
          revoked = true;
        }
      } catch { revoked = true; }
      finally { checking = false; }
      return !revoked;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    const storageFailure = (): never => {
      // Publication may have completed before a failed/retired handoff. Do not
      // keep live authority over an uncertain result or retry its increment.
      if (this.isCurrent(generation) && (writing || current())) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    const retain = (bytes: Buffer): void => {
      this.#pendingWrites.add(bytes);
      this.#pendingWriteBytes += bytes.length;
    };
    try {
      this.assertCurrent(generation);
      const snapshot = snapshotPrivatePlaybackHistoryUpdate(value);
      if (!snapshot) { return { status: 'invalid' }; }
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { return { status: 'busy' }; }
      requestBytes = Buffer.from(JSON.stringify(snapshot));
      if (requestBytes.length + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' }; }
      // Reserve before an authority callback can admit generation or export.
      retain(requestBytes);
      check();
      const queued = requestBytes;
      const result = await this.enqueue(generation, async store => {
        check();
        let policy: PrivateHubProtection;
        try { policy = await readPrivateHubProtection(store); }
        catch { return storageFailure(); }
        check();
        if (policy.recordPlaybackHistory !== true) { return { status: 'disabled' } as const; }
        let raw: Buffer | undefined;
        let catalogue: FinalObject;
        try {
          try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
          catch { return storageFailure(); }
          check();
          try {
            parseVhaJson(raw);
            catalogue = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
          } catch { return storageFailure(); }
        } finally { raw?.fill(0); }
        check();
        const update = JSON.parse(queued.toString('utf8')) as PrivatePlaybackHistoryUpdate;
        queued.fill(0);
        const image = catalogue.images[update.index];
        if (!image || privateVideoRevision(image) !== update.revision) { return { status: 'conflict' } as const; }
        const edited = applyPrivatePlaybackHistory(image, update);
        if (!edited) { return { status: 'invalid' } as const; }
        catalogue.images[update.index] = edited;
        const json = JSON.stringify(catalogue);
        const length = Buffer.byteLength(json);
        if (length > CATALOGUE_FILE_MAX_BYTES) { return { status: 'invalid' } as const; }
        if (length + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' } as const; }
        outputBytes = Buffer.from(json);
        retain(outputBytes);
        check();
        try {
          writing = true;
          const publication = store.writeRecord('catalogue', outputBytes, current);
          outputBytes.fill(0);
          await publication;
        } catch { return storageFailure(); }
        check();
        return { status: 'recorded', image: edited } as const;
      });
      check();
      return result;
    } catch {
      if (writing && this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    } finally {
      for (const bytes of [requestBytes, outputBytes]) {
        if (!bytes) { continue; }
        bytes.fill(0);
        if (this.#pendingWrites.delete(bytes)) { this.#pendingWriteBytes -= bytes.length; }
      }
    }
  }

  /** Review and reset one metric in the serial queue; confirmation receives only its bounded count. */
  async resetPlaybackHistory(
    generation: number, metric: PrivatePlaybackHistoryMetric, isCurrent: () => boolean,
    confirm: (count: number) => Promise<boolean>,
  ): Promise<PrivatePlaybackHistoryResetResult> {
    let reservation: Buffer | undefined;
    let outputBytes: Buffer | undefined;
    let revoked = false;
    let checking = false;
    let writing = false;
    const current = (): boolean => {
      if (revoked || checking) { return false; }
      checking = true;
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true || !this.isCurrent(generation)) {
          revoked = true;
        }
      } catch { revoked = true; }
      finally { checking = false; }
      return !revoked;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    const storageFailure = (): never => {
      if (this.isCurrent(generation) && (writing || current())) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    const retain = (bytes: Buffer): void => {
      this.#pendingWrites.add(bytes);
      this.#pendingWriteBytes += bytes.length;
    };
    try {
      this.assertCurrent(generation);
      if ((metric !== 'lastPlayed' && metric !== 'timesPlayed') || typeof confirm !== 'function') { return { status: 'invalid' }; }
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { return { status: 'busy' }; }
      reservation = Buffer.from(metric);
      if (reservation.length + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' }; }
      // Reserve before invoking main-owned callbacks, including the authority predicate.
      // Generation, export and password changes must not enter during confirmation.
      retain(reservation);
      check();
      const result = await this.enqueue(generation, async store => {
        check();
        let raw: Buffer | undefined;
        let catalogue: FinalObject;
        try {
          try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
          catch { return storageFailure(); }
          check();
          try {
            parseVhaJson(raw);
            // Keep unknown fields and legacy values; the validated projection can normalize them.
            catalogue = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
          } catch { return storageFailure(); }
        } finally { raw?.fill(0); }
        check();
        let count = 0;
        for (const image of catalogue.images) {
          if (!image || typeof image !== 'object' || !Object.hasOwn(image, metric) || image[metric] === 0) { continue; }
          if (++count > 100_000) { return { status: 'invalid' } as const; }
          // Explicit maintenance also clears malformed, deleted and folder-row metrics.
          image[metric] = 0;
        }
        if (!count) { return { status: 'unchanged' } as const; }
        const json = JSON.stringify(catalogue);
        const length = Buffer.byteLength(json);
        if (length > CATALOGUE_FILE_MAX_BYTES) { return { status: 'invalid' } as const; }
        if (length + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' } as const; }
        outputBytes = Buffer.from(json);
        retain(outputBytes);
        check();
        const accepted = await confirm(count);
        check();
        if (accepted !== true) { return { status: 'cancelled' } as const; }
        try {
          writing = true;
          const publication = store.writeRecord('catalogue', outputBytes, current);
          outputBytes.fill(0);
          await publication;
        } catch { return storageFailure(); }
        check();
        return { status: 'reset', count } as const;
      });
      check();
      return result;
    } catch {
      if (writing && this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    } finally {
      for (const bytes of [reservation, outputBytes]) {
        if (!bytes) { continue; }
        bytes.fill(0);
        if (this.#pendingWrites.delete(bytes)) { this.#pendingWriteBytes -= bytes.length; }
      }
    }
  }

  /** One guarded read/compare/write transaction; no whole-catalogue data crosses private IPC. */
  async updateVideoMetadata(
    generation: number, value: PrivateVideoMetadataUpdate, isCurrent: () => boolean,
  ): Promise<PrivateVideoMetadataResult> {
    let requestBytes: Buffer | undefined;
    let outputBytes: Buffer | undefined;
    let revoked = false;
    const current = (): boolean => {
      if (revoked) { return false; }
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true || !this.isCurrent(generation)) {
          revoked = true;
        }
      } catch { revoked = true; }
      return !revoked;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    const storageFailure = (): never => {
      if (current()) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    const retain = (bytes: Buffer): void => {
      this.#pendingWrites.add(bytes);
      this.#pendingWriteBytes += bytes.length;
    };
    try {
      check();
      const snapshot = snapshotPrivateVideoMetadataUpdate(value);
      check();
      if (!snapshot) { return { status: 'invalid' }; }
      if (this.#previewJob || this.#passwordChanging || this.#plaintextCopying || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { return { status: 'busy' }; }
      requestBytes = Buffer.from(JSON.stringify(snapshot));
      if (requestBytes.length + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' }; }
      retain(requestBytes);
      const queued = requestBytes;
      const result = await this.enqueue(generation, async store => {
        check();
        let raw: Buffer | undefined;
        let catalogue: FinalObject;
        try {
          try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
          catch { return storageFailure(); }
          check();
          try {
            // Validation may normalize source exclusions. Apply the edit to the
            // original JSON object so unrelated and unknown values stay intact.
            parseVhaJson(raw);
            catalogue = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
          } catch { return storageFailure(); }
        } finally { raw?.fill(0); }
        check();
        const update = JSON.parse(queued.toString('utf8')) as PrivateVideoMetadataUpdate;
        queued.fill(0);
        const image = catalogue.images[update.index];
        if (!image || privateVideoRevision(image) !== update.revision) { return { status: 'conflict' } as const; }
        const edited = applyPrivateVideoMetadata(image, update);
        if (!edited) { return { status: 'invalid' } as const; }
        catalogue.images[update.index] = edited;
        const json = JSON.stringify(catalogue);
        if (Buffer.byteLength(json) > CATALOGUE_FILE_MAX_BYTES) { return { status: 'invalid' } as const; }
        if (Buffer.byteLength(json) + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' } as const; }
        outputBytes = Buffer.from(json);
        retain(outputBytes);
        check();
        try {
          const writing = store.writeRecord('catalogue', outputBytes, current);
          outputBytes.fill(0);
          await writing;
        } catch { return storageFailure(); }
        check();
        return { status: 'saved', image: edited } as const;
      });
      check();
      return result;
    } catch { throw unavailable(); }
    finally {
      for (const bytes of [requestBytes, outputBytes]) {
        if (!bytes) { continue; }
        bytes.fill(0);
        if (this.#pendingWrites.delete(bytes)) { this.#pendingWriteBytes -= bytes.length; }
      }
    }
  }

  /** Change only one saved root after a native-selected, main-owned review. */
  /** Append one reviewed source location without scanning it or enabling watching. */
  async addSource(
    generation: number, review: PrivateSourceAdditionReview, isCurrent: () => boolean,
  ): Promise<{ status: 'added' | 'conflict' | 'invalid' | 'duplicate' | 'limit' | 'busy' }> {
    let outputBytes: Buffer | undefined;
    let writeReservation: Buffer | undefined;
    let revoked = false;
    let checking = false;
    let published = false;
    const current = (): boolean => {
      if (revoked || checking) { return false; }
      checking = true;
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true
          || !review.isCurrent() || !this.isCurrent(generation)) { revoked = true; }
      } catch { revoked = true; }
      finally { checking = false; }
      return !revoked;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    const storageFailure = (): never => {
      // A write may already have published before an error/cancellation arrives.
      // Close the live generation instead of continuing with uncertain authority.
      if (this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    try {
      this.assertCurrent(generation);
      if (!isPrivateSourceAdditionReview(review)) { return { status: 'invalid' }; }
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingWrites.size || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { return { status: 'busy' }; }
      // Reserve before invoking authority predicates or the first await: even a
      // reentrant native adapter cannot start generation/credentials over this write.
      writeReservation = Buffer.alloc(0);
      this.#pendingWrites.add(writeReservation);
      check();
      const result = await this.enqueue(generation, async store => {
        check();
        if (privateSourceRootsOverlap(review.newRoot, store.directory)) { return { status: 'invalid' } as const; }
        let raw: Buffer | undefined;
        let catalogue: FinalObject;
        try {
          try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
          catch { return storageFailure(); }
          check();
          try {
            parseVhaJson(raw);
            // The validator normalizes legacy fields; persist only the raw record
            // plus this one source entry so unknown/source preferences survive.
            catalogue = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
          } catch { return storageFailure(); }
        } finally { raw?.fill(0); }
        check();
        if (!review.matchesCatalogue(catalogue)) { return { status: 'conflict' } as const; }
        if (!await review.validate()) { throw unavailable(); }
        check();
        catalogue.inputDirs[review.sourceIndex] = { path: review.newRoot, watch: false };
        const json = JSON.stringify(catalogue);
        if (Buffer.byteLength(json) > CATALOGUE_FILE_MAX_BYTES) { return { status: 'limit' } as const; }
        if (Buffer.byteLength(json) + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' } as const; }
        try { parseVhaJson(json); }
        catch { return { status: 'invalid' } as const; }
        outputBytes = Buffer.from(json);
        this.#pendingWrites.add(outputBytes);
        this.#pendingWriteBytes += outputBytes.length;
        check();
        try {
          const writing = store.writeRecord('catalogue', outputBytes, current);
          outputBytes.fill(0);
          await writing;
          published = true;
        } catch { return storageFailure(); }
        check();
        return { status: 'added' } as const;
      });
      check();
      return result;
    } catch {
      if (published && this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    } finally {
      if (writeReservation) { this.#pendingWrites.delete(writeReservation); }
      if (outputBytes) {
        outputBytes.fill(0);
        if (this.#pendingWrites.delete(outputBytes)) { this.#pendingWriteBytes -= outputBytes.length; }
      }
    }
  }

  async relocateSource(
    generation: number, review: PrivateSourceRelocationReview, isCurrent: () => boolean,
  ): Promise<{ status: 'relocated' | 'conflict' | 'invalid' | 'busy' }> {
    let outputBytes: Buffer | undefined;
    let writeReservation: Buffer | undefined;
    let revoked = false;
    const current = (): boolean => {
      if (revoked) { return false; }
      try {
        if (!this.isCurrent(generation) || typeof isCurrent !== 'function' || isCurrent() !== true
          || !review.isCurrent() || !this.isCurrent(generation)) { revoked = true; }
      } catch { revoked = true; }
      return !revoked;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    const storageFailure = (): never => {
      if (current()) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    try {
      this.assertCurrent(generation);
      if (!isPrivateSourceRelocationReview(review)) { return { status: 'invalid' }; }
      check();
      if (this.#previewJob || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { return { status: 'busy' }; }
      // Reserve writer admission before the first await, including review validation.
      writeReservation = Buffer.alloc(0);
      this.#pendingWrites.add(writeReservation);
      const result = await this.enqueue(generation, async store => {
        check();
        let raw: Buffer | undefined;
        let catalogue: FinalObject;
        try {
          try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
          catch { return storageFailure(); }
          check();
          try {
            parseVhaJson(raw);
            // Preserve raw legacy/unknown fields, including source watch settings.
            catalogue = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
          } catch { return storageFailure(); }
        } finally { raw?.fill(0); }
        check();
        if (!review.matchesCatalogue(catalogue)) { return { status: 'conflict' } as const; }
        if (!await review.validate()) { throw unavailable(); }
        check();
        catalogue.inputDirs[review.sourceIndex].path = review.newRoot;
        const json = JSON.stringify(catalogue);
        if (Buffer.byteLength(json) > CATALOGUE_FILE_MAX_BYTES) { return { status: 'invalid' } as const; }
        if (Buffer.byteLength(json) + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' } as const; }
        outputBytes = Buffer.from(json);
        this.#pendingWrites.add(outputBytes);
        this.#pendingWriteBytes += outputBytes.length;
        check();
        try {
          const writing = store.writeRecord('catalogue', outputBytes, current);
          outputBytes.fill(0);
          await writing;
        } catch { return storageFailure(); }
        check();
        return { status: 'relocated' } as const;
      });
      check();
      return result;
    } catch { throw unavailable(); }
    finally {
      if (writeReservation) { this.#pendingWrites.delete(writeReservation); }
      if (outputBytes) {
        outputBytes.fill(0);
        if (this.#pendingWrites.delete(outputBytes)) { this.#pendingWriteBytes -= outputBytes.length; }
      }
    }
  }

  /** The selected still-image capability grants no access to an original video or source folder. */
  setCustomThumbnail(generation: number, source: PrivatePreviewSource, update: PrivateVideoRefreshUpdate,
    options: { signal?: AbortSignal; isCurrent: () => boolean }): Promise<{ status: 'updated' | 'conflict' | 'invalid' | 'busy' }> {
    let request: Readonly<PrivateVideoRefreshUpdate>;
    let externalSignal: AbortSignal | undefined;
    let authorized: () => boolean;
    try {
      this.assertCurrent(generation);
      const snapshot = snapshotPrivateVideoRefreshUpdate(update);
      if (!snapshot) { return Promise.resolve({ status: 'invalid' }); }
      if (!isPrivatePreviewSource(source) || !options || typeof options.isCurrent !== 'function') { throw unavailable(); }
      request = snapshot; externalSignal = options.signal; authorized = options.isCurrent;
      if ((externalSignal !== undefined && !(externalSignal instanceof AbortSignal)) || externalSignal?.aborted
        || !this.#hashes.has(source.hash)) { throw unavailable(); }
      this.assertCurrent(generation);
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingWrites.size || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { return Promise.resolve({ status: 'busy' }); }
    } catch { return Promise.reject(unavailable()); }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    this.#previewController = controller;
    externalSignal?.addEventListener('abort', abort, { once: true });
    const current = (): boolean => {
      try {
        if (!controller.signal.aborted && !externalSignal?.aborted && this.isCurrent(generation)
          && source.isCurrent() && authorized() === true && this.isCurrent(generation)
          && !controller.signal.aborted && !externalSignal?.aborted) { return true; }
      } catch { /* Never expose native-path diagnostics. */ }
      controller.abort(); return false;
    };
    const check = (): void => { if (!current()) { throw unavailable(); } };
    // Reserve the preview writer before any callback/read can reenter the session.
    const work = Promise.resolve().then(async (): Promise<{ status: 'updated' | 'conflict' | 'invalid' }> => {
      let cleanupFailure: Error | undefined;
      let failure: unknown;
      let result: { status: 'updated' | 'conflict' | 'invalid' } | undefined;
      try {
        result = await (async (): Promise<{ status: 'updated' | 'conflict' | 'invalid' }> => {
          check();
          const catalogue = await this.readCatalogue(generation); check();
          const image = catalogue.images[request.index];
          if (!image || privateVideoRevision(image) !== request.revision || image.hash !== source.hash) { return { status: 'conflict' }; }
          if (image.deleted || image.cleanName === '*FOLDER*' || catalogue.images.filter(row => row.hash === image.hash).length !== 1) {
            return { status: 'invalid' };
          }
          await setPrivateCustomThumbnail(this.assertCurrent(generation), source, catalogue.screenshotSettings.height,
            { signal: controller.signal, isCurrent: current });
          check();
          return { status: 'updated' };
        })();
      } catch (error) {
        if (isPrivatePreviewGenerationCleanupFailure(error)) { cleanupFailure = error; }
        failure = error;
      } finally {
        controller.abort(); externalSignal?.removeEventListener('abort', abort);
        try { await source.close(); }
        catch (error) { failure = cleanupFailure ?? error; }
      }
      if (failure !== undefined) { throw failure; }
      if (!result) { throw unavailable(); }
      return result;
    }).catch(error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) {
        this.#previewCleanupFailure = error;
        void this.lock('storage-error').catch(() => undefined);
        throw error;
      }
      throw unavailable();
    });
    const drained = work.then(() => undefined, error => { if (isPrivatePreviewGenerationCleanupFailure(error)) { throw error; } });
    this.#previewJob = drained;
    const cleanup = (): void => {
      if (this.#previewJob === drained) { this.#previewJob = undefined; }
      if (this.#previewController === controller) { this.#previewController = undefined; }
    };
    void drained.then(cleanup, cleanup);
    return work.then(result => {
      this.assertCurrent(generation);
      try { if (externalSignal?.aborted || authorized() !== true) { throw unavailable(); } }
      catch { throw unavailable(); }
      return result;
    }, error => { throw isPrivatePreviewGenerationCleanupFailure(error) ? error : unavailable(); });
  }

  /**
   * Main-only regeneration of an existing authenticated catalogue location.
   * Settings and strip count come from storage, never the request. One job per
   * session runs outside the catalogue queue; the backend also bounds jobs
   * globally. Accepted work consumes/closes the source capability when drained.
   * Changes to strip geometry await catalogue/preview transaction support.
   */
  generatePreviews(
    generation: number, source: PrivatePreviewSource, options: PrivateHubSessionPreviewGenerationOptions = {},
  ): Promise<PrivatePreviewSet> {
    let externalSignal: AbortSignal | undefined;
    try {
      this.assertCurrent(generation);
      externalSignal = options.signal;
      if (externalSignal !== undefined && !(externalSignal instanceof AbortSignal)) { throw unavailable(); }
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying || this.#pendingWrites.size > 0 || !isPrivatePreviewSource(source)
        || !this.#hashes.has(source.hash) || !source.isCurrent() || externalSignal?.aborted) { throw unavailable(); }
      this.assertCurrent(generation);
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying || this.#pendingWrites.size > 0) { throw unavailable(); }
    } catch { return Promise.reject(unavailable()); }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    this.#previewController = controller;
    externalSignal?.addEventListener('abort', abort, { once: true });
    const isCurrent = (): boolean => this.isCurrent(generation) && !controller.signal.aborted;
    const work = (async (): Promise<PrivatePreviewSet> => {
      try {
        const catalogue = await this.readCatalogue(generation);
        if (!isCurrent()) { throw unavailable(); }
        const matches = catalogue.images.filter(image => image.hash === source.hash
          && image.deleted !== true && image.cleanName !== '*FOLDER*');
        if (matches.length !== 1) { throw unavailable(); }
        const image = matches[0];
        const locationOwned = getImageLocations(image).some(location => {
          const root = catalogue.inputDirs[location.inputSource]?.path;
          return typeof root === 'string' && privatePreviewSourceMatchesLocation(source, { ...location, root, hash: image.hash });
        });
        if (!locationOwned || !isCurrent()) { throw unavailable(); }
        const result = await generatePrivateHubPreviews(this.assertCurrent(generation), source, catalogue.screenshotSettings,
          { signal: controller.signal, isCurrent, expectedScreenCount: image.screens });
        if (!isCurrent()) { throw unavailable(); }
        return result;
      } catch (error) { throw isPrivatePreviewGenerationCleanupFailure(error) ? error : unavailable(); }
      finally {
        controller.abort();
        externalSignal?.removeEventListener('abort', abort);
        await source.close();
      }
    })().catch(error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) {
        // An inherited descriptor may still be held by a decoder. Revoke keys
        // immediately and retain the failure even after the job promise settles.
        this.#previewCleanupFailure = error;
        void this.lock('storage-error').catch(() => undefined);
        throw error;
      }
      throw unavailable();
    });
    const drained = work.then(() => undefined, error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) { throw error; }
    });
    this.#previewJob = drained;
    const cleanup = (): void => {
      if (this.#previewJob === drained) { this.#previewJob = undefined; }
      if (this.#previewController === controller) { this.#previewController = undefined; }
    };
    void drained.then(cleanup, cleanup);
    return work.then(result => {
      this.assertCurrent(generation);
      if (externalSignal?.aborted) { throw unavailable(); }
      return result;
    }, error => { throw isPrivatePreviewGenerationCleanupFailure(error) ? error : unavailable(); });
  }

  /**
   * Manual, main-owned import of one selected file. A fresh preview namespace
   * is fully encrypted before a single catalogue append makes it reachable.
   * Admitted work consumes the source; rejected admission leaves it to caller.
   */
  importVideo(
    generation: number, source: PrivatePreviewSource, location: PrivatePreviewSourceLocation,
    options: { signal?: AbortSignal; isCurrent: () => boolean },
  ): Promise<PrivateVideoImportResult> {
    let selected: Readonly<PrivatePreviewSourceLocation>;
    let externalSignal: AbortSignal | undefined;
    let authorized: () => boolean;
    try {
      this.assertCurrent(generation);
      if (!isPrivatePreviewSource(source) || !options || typeof options.isCurrent !== 'function') { throw unavailable(); }
      selected = snapshotPrivateVideoImportLocation(location);
      externalSignal = options.signal;
      authorized = options.isCurrent;
      if ((externalSignal !== undefined && !(externalSignal instanceof AbortSignal)) || externalSignal?.aborted
        || !privatePreviewSourceMatchesLocation(source, selected) || !source.isCurrent() || authorized() !== true
        || this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingWrites.size > 0 || this.#pendingOperations >= MAX_PENDING_OPERATIONS) { throw unavailable(); }
      this.assertCurrent(generation);
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingWrites.size > 0 || this.#pendingOperations >= MAX_PENDING_OPERATIONS || externalSignal?.aborted) {
        throw unavailable();
      }
    } catch { return Promise.reject(unavailable()); }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    this.#previewController = controller;
    externalSignal?.addEventListener('abort', abort, { once: true });
    const isCurrent = (): boolean => {
      let current = false;
      try {
        current = !controller.signal.aborted && !externalSignal?.aborted && this.isCurrent(generation)
          && authorized() === true && source.isCurrent() && this.isCurrent(generation)
          && !controller.signal.aborted && !externalSignal?.aborted;
      } catch { /* Main-owned callbacks cannot leak path-bearing errors. */ }
      if (!current) { controller.abort(); }
      return current;
    };
    const check = (): void => { if (!isCurrent()) { throw unavailable(); } };
    const storageFailure = (): never => {
      if (this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    // Deferral lets #previewJob close mutation admission before any callback,
    // catalogue read or descriptor use can yield/reenter this session.
    const work = Promise.resolve().then(async (): Promise<PrivateVideoImportResult> => {
      let outputBytes: Buffer | undefined;
      try {
        check();
        const catalogue = await this.enqueue(generation, async store => {
          let raw: Buffer | undefined;
          try {
            try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
            catch { return storageFailure(); }
            check();
            try {
              parseVhaJson(raw);
              // Retain unknown row/source fields and original exclusion order.
              return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
            } catch { return storageFailure(); }
          } finally { raw?.fill(0); }
        });
        check();
        const eligibility = checkPrivateVideoImport(catalogue, selected);
        if (eligibility !== 'ready') { return { status: eligibility }; }
        if (catalogue.images.length >= MAX_CATALOGUE_HASHES || catalogueHashes(catalogue).size >= MAX_CATALOGUE_HASHES) {
          return { status: 'invalid' };
        }
        let metadata: PrivateVideoMetadata | undefined;
        const set = await generatePrivateHubPreviews(this.assertCurrent(generation), source, catalogue.screenshotSettings,
          { signal: controller.signal, isCurrent, onMetadata: value => {
            check();
            if (metadata) { throw unavailable(); }
            metadata = Object.freeze({ ...value });
          } });
        check();
        if (!metadata) { throw unavailable(); }
        const index = catalogue.images.length;
        catalogue.images.push(createPrivateImportedVideo(source, selected, metadata, set, index));
        catalogue.numOfFolders = new Set(catalogue.images.map(image => image.partialPath)).size;
        const json = JSON.stringify(catalogue);
        if (Buffer.byteLength(json) + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'invalid' }; }
        const hashes = catalogueHashes(parseVhaJson(json));
        outputBytes = Buffer.from(json);
        this.#pendingWrites.add(outputBytes);
        this.#pendingWriteBytes += outputBytes.length;
        const snapshot = outputBytes;
        check();
        await this.enqueue(generation, async store => {
          check();
          try {
            const writing = store.writeRecord('catalogue', snapshot, isCurrent);
            snapshot.fill(0);
            await writing;
            // Publication may already have committed. Lost authority must lock
            // rather than retain an old preview allowlist for the new catalogue.
            check();
            this.#hashes = hashes;
          } catch { return storageFailure(); }
        });
        check();
        return { status: 'imported', index };
      } finally {
        controller.abort();
        externalSignal?.removeEventListener('abort', abort);
        if (outputBytes) {
          outputBytes.fill(0);
          if (this.#pendingWrites.delete(outputBytes)) { this.#pendingWriteBytes -= outputBytes.length; }
        }
        await source.close();
      }
    }).catch(error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) {
        this.#previewCleanupFailure = error;
        void this.lock('storage-error').catch(() => undefined);
        throw error;
      }
      throw unavailable();
    });
    const drained = work.then(() => undefined, error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) { throw error; }
    });
    this.#previewJob = drained;
    const cleanup = (): void => {
      if (this.#previewJob === drained) { this.#previewJob = undefined; }
      if (this.#previewController === controller) { this.#previewController = undefined; }
    };
    void drained.then(cleanup, cleanup);
    return work.then(result => {
      this.assertCurrent(generation);
      try { if (externalSignal?.aborted || authorized() !== true) { throw unavailable(); } }
      catch { throw unavailable(); }
      return result;
    }, error => { throw isPrivatePreviewGenerationCleanupFailure(error) ? error : unavailable(); });
  }

  /**
   * Refresh one saved original into a fresh encrypted namespace. Only the final
   * catalogue replacement exposes its technical fields and complete previews.
   * Admitted work owns the source until decoder/descriptor drainage completes.
   */
  refreshVideo(
    generation: number, source: PrivatePreviewSource, location: PrivatePreviewSourceLocation,
    update: PrivateVideoRefreshUpdate, options: { signal?: AbortSignal; isCurrent: () => boolean },
  ): Promise<PrivateVideoRefreshResult> {
    let selected: Readonly<PrivatePreviewSourceLocation>;
    let request: Readonly<PrivateVideoRefreshUpdate>;
    let externalSignal: AbortSignal | undefined;
    let authorized: () => boolean;
    try {
      this.assertCurrent(generation);
      if (!isPrivatePreviewSource(source) || !options || typeof options.isCurrent !== 'function') { throw unavailable(); }
      const snapshot = snapshotPrivateVideoRefreshUpdate(update);
      if (!snapshot) { return Promise.resolve({ status: 'invalid' }); }
      request = snapshot;
      selected = snapshotPrivateVideoImportLocation(location);
      externalSignal = options.signal;
      authorized = options.isCurrent;
      if ((externalSignal !== undefined && !(externalSignal instanceof AbortSignal)) || externalSignal?.aborted
        || !privatePreviewSourceMatchesLocation(source, selected)) { throw unavailable(); }
      if (this.#previewJob || this.#protectionSaving || this.#passwordChanging || this.#plaintextCopying
        || this.#pendingWrites.size > 0 || this.#pendingOperations >= MAX_PENDING_OPERATIONS) {
        return Promise.resolve({ status: 'busy' });
      }
    } catch { return Promise.reject(unavailable()); }
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    let checking = false;
    let writing = false;
    const isCurrent = (): boolean => {
      if (checking) { return false; }
      let current = false;
      checking = true;
      try {
        current = !controller.signal.aborted && !externalSignal?.aborted && this.isCurrent(generation)
          && authorized() === true && source.isCurrent() && this.isCurrent(generation)
          && !controller.signal.aborted && !externalSignal?.aborted;
      } catch { /* Trusted callbacks still cannot leak private diagnostics. */ }
      finally { checking = false; }
      if (!current) { controller.abort(); }
      return current;
    };
    const check = (): void => { if (!isCurrent()) { throw unavailable(); } };
    const storageFailure = (): never => {
      if (this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    };
    // The first authority/source callback runs after admission has been reserved.
    const work = Promise.resolve().then(async (): Promise<PrivateVideoRefreshResult> => {
      let outputBytes: Buffer | undefined;
      try {
        check();
        const catalogue = await this.enqueue(generation, async store => {
          let raw: Buffer | undefined;
          try {
            try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
            catch { return storageFailure(); }
            check();
            try {
              parseVhaJson(raw);
              return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
            } catch { return storageFailure(); }
          } finally { raw?.fill(0); }
        });
        check();
        const eligibility = checkPrivateVideoRefresh(catalogue, selected, request);
        if (eligibility !== 'ready') { return { status: eligibility }; }
        const namespaceTaken = await this.enqueue(generation, async store => {
          check();
          try { return await readPrivatePreviewSet(store, selected.hash) !== undefined; }
          catch { return storageFailure(); }
        });
        check();
        if (namespaceTaken) { return { status: 'conflict' }; }
        let metadata: PrivateVideoMetadata | undefined;
        const set = await generatePrivateHubPreviews(this.assertCurrent(generation), source, catalogue.screenshotSettings,
          { signal: controller.signal, isCurrent, onMetadata: value => {
            check();
            if (metadata) { throw unavailable(); }
            metadata = Object.freeze({ ...value });
          } });
        check();
        if (!metadata) { throw unavailable(); }
        const replacement = createPrivateRefreshedVideo(catalogue.images[request.index], source, selected, metadata, set);
        // Re-read under the serial queue immediately before publication. Public
        // mutation admission is closed, but never overwrite an unexpected writer.
        return await this.enqueue(generation, async store => {
          check();
          let raw: Buffer | undefined;
          let latest: FinalObject;
          try {
            try { raw = await store.readRecord('catalogue', CATALOGUE_FILE_MAX_BYTES); }
            catch { return storageFailure(); }
            check();
            try {
              parseVhaJson(raw);
              latest = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) as FinalObject;
            } catch { return storageFailure(); }
          } finally { raw?.fill(0); }
          check();
          const latestEligibility = checkPrivateVideoRefresh(latest, selected, request);
          if (latestEligibility !== 'ready') { return { status: latestEligibility }; }
          if (JSON.stringify(latest.screenshotSettings) !== JSON.stringify(catalogue.screenshotSettings)) {
            return { status: 'conflict' };
          }
          latest.images[request.index] = replacement;
          const json = JSON.stringify(latest);
          const length = Buffer.byteLength(json);
          if (length > CATALOGUE_FILE_MAX_BYTES) { return { status: 'invalid' }; }
          if (length + this.#pendingWriteBytes > CATALOGUE_FILE_MAX_BYTES) { return { status: 'busy' }; }
          const hashes = catalogueHashes(parseVhaJson(json));
          outputBytes = Buffer.from(json);
          this.#pendingWrites.add(outputBytes);
          this.#pendingWriteBytes += outputBytes.length;
          check();
          try {
            writing = true;
            const publication = store.writeRecord('catalogue', outputBytes, isCurrent);
            outputBytes.fill(0);
            await publication;
            // Uncertain publication must retire both the old and new authority.
            check();
            this.#hashes = hashes;
          } catch { return storageFailure(); }
          check();
          return { status: 'refreshed', image: replacement };
        });
      } finally {
        controller.abort();
        externalSignal?.removeEventListener('abort', abort);
        if (outputBytes) {
          outputBytes.fill(0);
          if (this.#pendingWrites.delete(outputBytes)) { this.#pendingWriteBytes -= outputBytes.length; }
        }
        await source.close();
      }
    }).catch(error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) {
        this.#previewCleanupFailure = error;
        void this.lock('storage-error').catch(() => undefined);
        throw error;
      }
      if (writing && this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
      throw unavailable();
    });
    const drained = work.then(() => undefined, error => {
      if (isPrivatePreviewGenerationCleanupFailure(error)) { throw error; }
    });
    this.#previewController = controller;
    this.#previewJob = drained;
    externalSignal?.addEventListener('abort', abort, { once: true });
    const cleanup = (): void => {
      if (this.#previewJob === drained) { this.#previewJob = undefined; }
      if (this.#previewController === controller) { this.#previewController = undefined; }
    };
    void drained.then(cleanup, cleanup);
    return work.then(result => {
      try {
        this.assertCurrent(generation);
        if (externalSignal?.aborted || authorized() !== true || !this.isCurrent(generation) || externalSignal?.aborted) { throw unavailable(); }
        return result;
      } catch {
        // Source cleanup is awaited after publication. Cancellation during that
        // drain can no longer safely return the old renderer row as current.
        if (writing && this.isCurrent(generation)) { void this.lock('storage-error').catch(() => undefined); }
        throw unavailable();
      }
    }, error => { throw isPrivatePreviewGenerationCleanupFailure(error) ? error : unavailable(); });
  }

  async createPreviewResponse(
    generation: number, kind: PrivateHubPreviewKind, hash: string, request: Request,
    options: PrivateHubPreviewResponseOptions = {},
  ): Promise<Response> {
    let release: (() => void) | undefined;
    const isAuthorized = options.isAuthorized;
    const isCurrent = (): boolean => {
      try {
        return this.isCurrent(generation) && this.#hashes.has(hash)
          && (isAuthorized === undefined || isAuthorized() === true)
          && this.isCurrent(generation) && this.#hashes.has(hash);
      } catch { return false; }
    };
    try {
      this.assertCurrent(generation);
      if (kind !== 'thumbnail' && kind !== 'filmstrip' && kind !== 'clip-poster' && kind !== 'clip') { throw unavailable(); }
      release = this.reserveResponse(kind === 'clip' ? PRIVATE_HUB_MEDIA_CHUNK_BYTES : PRIVATE_HUB_MAX_IMAGE_BYTES);
      const onComplete = release;
      const response = await this.enqueue(generation, async store => {
        if (typeof hash !== 'string' || !HASH_PATTERN.test(hash) || !isCurrent()) { throw unavailable(); }
        if (kind === 'clip') {
          const mediaId = await resolvePrivatePreviewId(store, hash, kind);
          if (!isCurrent()) { throw unavailable(); }
          return createPrivateHubMediaResponse(store, mediaId, request, { isCurrent, contentType: 'video/mp4', onComplete });
        }
        return createPrivateHubImageResponse(store, kind, hash, request, { isCurrent, onComplete });
      }, response => { void response.body?.cancel().catch(() => undefined); });
      if (!isCurrent()) {
        void response.body?.cancel().catch(() => undefined);
        throw unavailable();
      }
      if (!response.body) { release(); }
      return response;
    } catch { release?.(); throw unavailable(); }
  }

  private reserveResponse(bytes: number): () => void {
    if (this.#responseReservations.size >= MAX_OUTSTANDING_RESPONSES
      || this.#reservedResponseBytes + bytes > MAX_RESERVED_RESPONSE_BYTES) { throw unavailable(); }
    const release = (): void => {
      if (this.#responseReservations.delete(release)) { this.#reservedResponseBytes -= bytes; }
    };
    this.#responseReservations.add(release);
    this.#reservedResponseBytes += bytes;
    return release;
  }
}
