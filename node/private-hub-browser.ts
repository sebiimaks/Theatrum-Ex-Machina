import { app, BrowserWindow, dialog, powerMonitor, session, type Session, type Event, type WebContents } from 'electron';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PrivateHubSession } from './private-hub-session';
import { THEATRUM_APP_PROTOCOL } from '../interfaces/theatrum-protocol';
import { createPrivateBrowserProtocolHandler, createPrivateUnlockProtocolHandler, isPrivateBrowserRequestAllowed,
  isPrivateUnlockRequestAllowed, createPrivateConversionProtocolHandler, isPrivateConversionRequestAllowed,
  createPrivateRecoveryProtocolHandler, isPrivateRecoveryRequestAllowed, PRIVATE_BROWSER_ENTRY_URL } from './private-browser-protocol';
import { registerPrivateConversionRequest } from './private-conversion-request';
import type { PrivateConversionReview, PrivateConversionProgress } from '../interfaces/private-conversion';
import { registerPrivatePasswordRequest } from './private-password-request';
import { registerPrivateGalleryRequest } from './private-gallery-request';
import { PrivateSourcePlayback } from './private-source-playback';
import { PrivateHubIdleLock } from './private-hub-idle-lock';
import { acquirePrivateNativeMenu, isPrivateNativeMenuCleanupFailure } from './private-native-menu';
import type { PrivateHubPreparedOpen, PrivateHubUnlockChoice } from './private-hub-open';
import { privateNativeInputAction } from './private-native-input';
import { getPrivateUiPath } from './private-ui-paths';
import { privateConversionDestination } from './private-conversion-destination';

/** External ownership is main-only and requires a caller-owned abort lifetime. */
export type PrivateHubLifecycle = 'standalone' | 'external';

export interface PrivateHubBrowserOptions {
  readonly hub: PrivateHubSession;
  readonly generation: number;
  /** Main-owned packaged application assets, never a hub or source directory. */
  readonly appDirectory: string;
  /** Additional main-owned transition lifetime, never renderer supplied. */
  readonly signal?: AbortSignal;
  readonly isAuthorized?: () => boolean;
  /** An outer main coordinator may own all system events and the final quit. */
  readonly lifecycle?: PrivateHubLifecycle;
}

export interface PrivatePasswordPromptOptions {
  /** Main-only no-prompt query, exposing only availability to this private frame. */
  readonly touchIdAvailable?: () => Promise<boolean>;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  /** Native synthetic verification may keep the window hidden. */
  readonly visible?: boolean;
  /** An outer main coordinator may own all system events and the final quit. */
  readonly lifecycle?: PrivateHubLifecycle;
}

export interface PrivateConversionPromptOptions {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly visible?: boolean;
  readonly lifecycle?: PrivateHubLifecycle;
  readonly review: PrivateConversionReview;
  /** Abort conversion work synchronously; browser disposal then drains the request. */
  readonly onRetire: () => void;
  readonly start: (password: string, allowMissingPreviews: boolean,
    onProgress: (progress: PrivateConversionProgress) => void,
    chooseDestination: () => Promise<string | undefined>) => Promise<PrivateHubPreparedOpen | undefined>;
}

export interface PrivateCatalogueRecoveryPromptOptions {
  readonly review: Readonly<{ videoCount: number }>;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly visible?: boolean;
  readonly lifecycle?: PrivateHubLifecycle;
}

type BrowserAuthority = { kind: 'hub'; options: PrivateHubBrowserOptions }
  | { kind: 'password'; options: PrivatePasswordPromptOptions; submitted: (password: PrivateHubUnlockChoice) => void }
  | { kind: 'conversion'; options: PrivateConversionPromptOptions; prepared: (result: PrivateHubPreparedOpen) => void }
  | { kind: 'recovery'; options: PrivateCatalogueRecoveryPromptOptions };

let activeBrowser: PrivateHubBrowser | undefined;
const disposedFailures = new WeakSet<Error>();
function unavailable(disposed = false): Error {
  const error = new Error('The private browser is unavailable.');
  if (disposed) { disposedFailures.add(error); }
  return error;
}

/** Main-only factory result classification; never inferred from renderer-controlled error text. */
export function isPrivateBrowserDisposedFailure(error: unknown): boolean {
  return error instanceof Error && disposedFailures.has(error);
}

/**
 * Main-only, single-use browser capsule. No ordinary preload, mutable Electron
 * session, window, key, or source path is exposed to the renderer or caller.
 * Dedicated gallery and password bridges never grant ordinary renderer access.
 */
export class PrivateHubBrowser {
  readonly #hub: PrivateHubSession | undefined;
  readonly #generation: number | undefined;
  readonly #hubRevokedDrain: Promise<void> | undefined;
  readonly #signal: AbortSignal;
  readonly #transitionSignal: AbortSignal | undefined;
  readonly #isAuthorized: () => boolean;
  readonly #appDirectory: string;
  readonly #submitted: ((password: PrivateHubUnlockChoice) => void) | undefined;
  readonly #touchIdAvailable: (() => Promise<boolean>) | undefined;
  readonly #observesSystemLifecycle: boolean;
  readonly #conversion?: PrivateConversionPromptOptions;
  readonly #prepared?: (result: PrivateHubPreparedOpen) => void;
  readonly #recovery?: PrivateCatalogueRecoveryPromptOptions;
  #recoveryDialogDrain?: Promise<void>;
  #recoveryDialogAbort?: AbortController;
  #disposeConversionRequest?: () => Promise<void>;
  #disposePasswordRequest: (() => Promise<void>) | undefined;
  #disposeGalleryRequest: (() => Promise<void>) | undefined;
  #playback?: PrivateSourcePlayback;
  #idleLock: PrivateHubIdleLock | undefined;
  #nativeMenu: ReturnType<typeof acquirePrivateNativeMenu> | undefined;
  #session: Session | undefined;
  #window: BrowserWindow | undefined;
  #state: 'opening' | 'open' | 'closed' = 'opening';
  #retiring = false;
  #cleanupFailed = false;
  #cleanupComplete = false;
  #quitRequested = false;
  #resolveClosed: () => void;
  readonly #closed: Promise<void>;

  private constructor(authority: BrowserAuthority) {
    this.#observesSystemLifecycle = authority.options.lifecycle !== 'external';
    if (authority.kind === 'hub') {
      const options = authority.options;
      this.#hub = options.hub;
      this.#generation = options.generation;
      this.#appDirectory = options.appDirectory;
      this.#signal = options.hub.revocationSignal(options.generation);
      this.#hubRevokedDrain = options.hub.revocationDrained(options.generation);
      this.#transitionSignal = options.signal;
      this.#isAuthorized = options.isAuthorized ?? (() => true);
    } else if (authority.kind === 'password') {
      this.#appDirectory = path.resolve(__dirname, '../private-unlock');
      this.#signal = authority.options.signal;
      this.#isAuthorized = authority.options.isCurrent;
      this.#submitted = authority.submitted;
      this.#touchIdAvailable = authority.options.touchIdAvailable;
    } else if (authority.kind === 'recovery') {
      this.#recovery = authority.options;
      this.#appDirectory = path.resolve(__dirname, '../private-recovery');
      this.#signal = authority.options.signal;
      this.#isAuthorized = authority.options.isCurrent;
    } else {
      this.#conversion = Object.freeze({ ...authority.options });
      this.#prepared = authority.prepared;
      this.#appDirectory = path.resolve(__dirname, '../private-conversion');
      this.#signal = authority.options.signal;
      this.#isAuthorized = authority.options.isCurrent;
    }
    this.#closed = new Promise(resolve => { this.#resolveClosed = resolve; });
  }

  static async create(options: PrivateHubBrowserOptions): Promise<PrivateHubBrowser> {
    let browser: PrivateHubBrowser | undefined;
    try {
      if (!app.isReady() || activeBrowser || !options?.hub?.isCurrent(options.generation)) { throw unavailable(); }
      if (options.lifecycle === 'external' && !(options.signal instanceof AbortSignal)) { throw unavailable(); }
      browser = new PrivateHubBrowser({ kind: 'hub', options });
      activeBrowser = browser;
      await browser.initialize();
      browser.assertCurrent();
      return browser;
    } catch {
      await browser?.close().catch(() => undefined);
      throw unavailable(browser ? browser.#cleanupComplete && !browser.#cleanupFailed && !browser.#window : !activeBrowser);
    }
  }

  /** A one-use credential window. Never returns a password until its browser has been destroyed and cleared. */
  static async requestPassword(options: PrivatePasswordPromptOptions): Promise<PrivateHubUnlockChoice | undefined> {
    let browser: PrivateHubBrowser | undefined;
    let password: PrivateHubUnlockChoice | undefined;
    try {
      const signal = options.signal;
      const isCurrent = options.isCurrent;
      const visible = options.visible !== false;
      const lifecycle = options.lifecycle;
      if (lifecycle === 'external' && !(signal instanceof AbortSignal)) { throw unavailable(); }
      if (!app.isReady() || activeBrowser || signal.aborted || isCurrent() !== true) { throw unavailable(); }
      browser = new PrivateHubBrowser({ kind: 'password', options: { signal, isCurrent, lifecycle, touchIdAvailable: options.touchIdAvailable }, submitted: value => {
        password = value;
        browser!.retire();
      } });
      activeBrowser = browser;
      await browser.initialize();
      if (visible) { browser.show(); }
      await browser.closed;
      if (browser.status.cleanupFailed) { throw unavailable(); }
      const authorized = !signal.aborted && isCurrent() === true;
      return authorized && !signal.aborted ? password : undefined;
    } catch {
      await browser?.close().catch(() => undefined);
      throw unavailable(browser ? browser.#cleanupComplete && !browser.#cleanupFailed && !browser.#window : !activeBrowser);
    } finally { password = undefined; }
  }

  /** A one-use creation window; prepared credentials leave only after confirmed browser/work drainage. */
  static async requestConversion(options: PrivateConversionPromptOptions): Promise<PrivateHubPreparedOpen | undefined> {
    let browser: PrivateHubBrowser | undefined;
    let prepared: PrivateHubPreparedOpen | undefined;
    try {
      const captured = Object.freeze({ ...options });
      const { signal, isCurrent } = captured;
      if (!(signal instanceof AbortSignal) || !app.isReady() || activeBrowser || signal.aborted || isCurrent() !== true) {
        throw unavailable();
      }
      browser = new PrivateHubBrowser({ kind: 'conversion', options: captured, prepared: value => { prepared = value; } });
      activeBrowser = browser;
      await browser.initialize();
      if (captured.visible !== false) { browser.show(); }
      await browser.closed;
      if (browser.status.cleanupFailed) { throw unavailable(); }
      const authorized = !signal.aborted && isCurrent() === true;
      return authorized && !signal.aborted ? prepared : undefined;
    } catch {
      await browser?.close().catch(() => undefined);
      throw unavailable(browser ? browser.#cleanupComplete && !browser.#cleanupFailed && !browser.#window : !activeBrowser);
    } finally { prepared = undefined; }
  }

  /** Main-only recovery review; no catalogue, key, path or bridge enters its renderer. */
  static async requestCatalogueRecovery(options: PrivateCatalogueRecoveryPromptOptions): Promise<boolean> {
    let browser: PrivateHubBrowser | undefined;
    try {
      const { signal, isCurrent, visible, lifecycle } = options;
      const review = options.review;
      const videoCount = review?.videoCount;
      if (!(signal instanceof AbortSignal) || typeof isCurrent !== 'function' || !review
        || Reflect.ownKeys(review).length !== 1 || !Object.hasOwn(review, 'videoCount')
        || !Number.isSafeInteger(videoCount) || videoCount < 0
        || !app.isReady() || activeBrowser) { throw unavailable(); }
      if (signal.aborted || isCurrent() !== true || signal.aborted) { return false; }
      const captured = Object.freeze({ signal, isCurrent, visible, lifecycle,
        review: Object.freeze({ videoCount }) });
      browser = new PrivateHubBrowser({ kind: 'recovery', options: captured });
      activeBrowser = browser;
      await browser.initialize();
      if (visible !== false) { browser.show(); }
      const accepted = await browser.confirmCatalogueRecovery();
      await browser.close();
      if (!browser.#cleanupComplete || browser.#cleanupFailed || browser.#window) { throw unavailable(); }
      return accepted && !signal.aborted && isCurrent() === true && !signal.aborted;
    } catch {
      const cancelled = !!browser && browser.#state === 'closed';
      await browser?.close().catch(() => undefined);
      const disposed = browser ? browser.#cleanupComplete && !browser.#cleanupFailed && !browser.#window : !activeBrowser;
      if (cancelled && disposed) { return false; }
      throw unavailable(disposed);
    }
  }

  private async confirmCatalogueRecovery(): Promise<boolean> {
    if (!this.current()) { return false; }
    const window = this.#window;
    if (!this.#recovery || !window || window.isDestroyed()) { throw unavailable(); }
    // Reserve the drain before invoking native code: an adapter can synchronously
    // abort or close the parent before returning its pending dialog promise.
    let settled!: () => void;
    this.#recoveryDialogAbort = new AbortController();
    this.#recoveryDialogDrain = new Promise<void>(resolve => { settled = resolve; });
    try {
      const count = this.#recovery.review.videoCount;
      const result = await dialog.showMessageBox(window, {
        signal: this.#recoveryDialogAbort.signal, type: 'warning', title: 'Restore catalogue backup?', message: 'Restore catalogue backup?',
        detail: `The current catalogue could not be read. The verified encrypted backup contains ${count} ${count === 1 ? 'video' : 'videos'}. `
          + 'Restoring it may undo recent notes, tags, ratings and playback history, remove newer entries, or bring back removed entries. '
          + 'Previews and protection settings will stay current. Any damaged catalogue file will be preserved as encrypted recovery evidence.',
        buttons: ['Restore catalogue', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      });
      return this.current() && !window.isDestroyed() && result.response === 0;
    } catch (error) {
      if (!this.current()) { return false; }
      throw error;
    } finally { settled(); }
  }

  get status(): Readonly<{ state: 'opening' | 'open' | 'closed'; cleanupFailed: boolean }> {
    return Object.freeze({ state: this.#state, cleanupFailed: this.#cleanupFailed });
  }

  /** Resolves after renderer, browser and captured hub-generation cleanup attempts; inspect cleanupFailed. */
  get closed(): Promise<void> { return this.#closed; }

  private active = (): boolean => this.#state !== 'closed' && !this.#signal.aborted && !this.#transitionSignal?.aborted;
  private lifetimeCurrent = (): boolean => {
    try {
      return this.active() && this.#isAuthorized() === true
        && (!this.#hub || this.#hub.isCurrent(this.#generation!)) && this.active();
    } catch { return false; }
  };
  private currentLifetimeOrRetire = (): boolean => {
    if (!this.active()) { this.retire(); return false; }
    try {
      if (this.#nativeMenu && !this.#nativeMenu.check()) { this.#cleanupFailed = true; this.retire(); return false; }
    } catch { this.#cleanupFailed = true; this.retire(); return false; }
    if (this.lifetimeCurrent()) { return true; }
    // Main authority can disappear without an AbortSignal notification. Any
    // observation must destroy decoded state, not merely stop future delivery.
    this.retire();
    return false;
  };
  private current = (): boolean => this.currentLifetimeOrRetire() && (!this.#idleLock || this.#idleLock.check());

  private assertCurrent(): void { if (!this.current()) { throw unavailable(); } }

  private readonly onRevoked = (): void => {
    if (this.#retiring && this.#cleanupComplete) { this.releaseAdmission(); }
    else { this.retire(); }
  };
  private readonly onSystemLock = (): void => { this.retire(); };
  private readonly onQuit = (event: Event): void => {
    event.preventDefault();
    if (this.#quitRequested) { return; }
    this.#quitRequested = true;
    this.retire();
    void this.#closed.then(() => app.quit());
  };

  private nativeEdit(action: 'paste' | 'select-all'): void {
    if (this.#recovery) { return; }
    if (!this.current()) { return; }
    // A deliberate native action only. DOM policy limits incoming paste to
    // enabled credential fields. Main never reads or retains clipboard data.
    try {
      const window = this.#window;
      if (!window || window.isDestroyed() || window.webContents.isDestroyed() || !window.webContents.isFocused()) { return; }
      if (action === 'paste') { window.webContents.paste(); }
      else { window.webContents.selectAll(); }
      this.current();
    } catch { this.#cleanupFailed = true; this.retire(); throw unavailable(); }
  }

  /** Fullscreen changes presentation only; it never grants capture or file access. */
  private allowFullscreen(contents: WebContents | null, permission: string,
    details: { isMainFrame: boolean; requestingUrl?: string } | undefined): boolean {
    try {
      if (permission !== 'fullscreen' || !this.#hub || this.#state !== 'open' || !this.current()
        || !this.#window || this.#window.isDestroyed() || contents !== this.#window.webContents
        || contents.isDestroyed() || details?.isMainFrame !== true
        || details.requestingUrl !== PRIVATE_BROWSER_ENTRY_URL || contents.getURL() !== PRIVATE_BROWSER_ENTRY_URL) { return false; }
      const frame = contents.mainFrame;
      return !frame.detached && !frame.isDestroyed() && frame.parent === null
        && frame.url === PRIVATE_BROWSER_ENTRY_URL && this.current();
    } catch { return false; }
  }

  // Construct persistent session callbacks outside initialize() so their
  // lexical scope cannot retain its window-local values after retirement.
  private configureSessionCallbacks(isolated: Session): void {
    isolated.setPreloads([]);
    isolated.setSpellCheckerEnabled(false);
    isolated.setPermissionRequestHandler((contents, permission, callback, details) => {
      callback(this.allowFullscreen(contents, permission, details));
    });
    isolated.setPermissionCheckHandler((contents, permission, origin, details) =>
      origin === 'theatrum://app' && this.allowFullscreen(contents, permission, details));
    isolated.setDevicePermissionHandler(() => false);
    isolated.setDisplayMediaRequestHandler((_request, callback) => callback({}), { useSystemPicker: false });
    isolated.on('will-download', event => event.preventDefault());
    // No filter: this also covers custom schemes and websocket requests.
    // This handler remains installed on retired sessions and denies everything.
    isolated.webRequest.onBeforeRequest((details, callback) => {
      let allowed = false;
      try {
        const routeAllowed = this.#recovery ? isPrivateRecoveryRequestAllowed : this.#conversion ? isPrivateConversionRequestAllowed
          : this.#submitted ? isPrivateUnlockRequestAllowed : isPrivateBrowserRequestAllowed;
        allowed = this.current() && routeAllowed(details.url, details.method)
          && !!this.#window && !this.#window.isDestroyed() && details.webContentsId === this.#window.webContents.id
          && details.resourceType !== 'subFrame'
          && (details.resourceType !== 'mainFrame' || details.url === PRIVATE_BROWSER_ENTRY_URL);
      } catch { /* no diagnostic URL is logged */ }
      callback({ cancel: !allowed });
    });
    isolated.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = { ...details.requestHeaders };
      for (const name of Object.keys(headers)) {
        if (['cookie', 'authorization', 'proxy-authorization', 'referer'].includes(name.toLowerCase())) { delete headers[name]; }
      }
      callback({ requestHeaders: headers, cancel: !this.current() });
    });
  }

  private createPlayback(): PrivateSourcePlayback {
    return new PrivateSourcePlayback({ signal: this.#signal, isCurrent: this.current,
      onFailure: () => { this.#cleanupFailed = true; this.retire(); } });
  }

  private async initialize(): Promise<void> {
    try {
      this.#nativeMenu = acquirePrivateNativeMenu({ kind: this.#recovery ? 'recovery' : this.#conversion ? 'conversion' : this.#submitted ? 'password' : 'hub',
        onClose: () => this.retire(), onPaste: () => this.nativeEdit('paste'), onSelectAll: () => this.nativeEdit('select-all') });
    } catch (error) {
      if (isPrivateNativeMenuCleanupFailure(error)) { this.#cleanupFailed = true; }
      throw error;
    }
    this.#signal.addEventListener('abort', this.onRevoked, { once: true });
    this.#transitionSignal?.addEventListener('abort', this.onRevoked, { once: true });
    if (this.#observesSystemLifecycle) {
      powerMonitor.on('suspend', this.onSystemLock);
      powerMonitor.on('lock-screen', this.onSystemLock);
      powerMonitor.on('shutdown', this.onSystemLock);
      app.on('before-quit', this.onQuit);
    }
    this.assertCurrent();
    if (this.#hub) {
      const protection = await this.#hub.readProtection(this.#generation!);
      this.assertCurrent();
      this.#idleLock = new PrivateHubIdleLock({ minutes: protection.autoLockMinutes,
        isCurrent: this.currentLifetimeOrRetire, onLock: () => this.retire() });
      this.assertCurrent();
    }
    // Never reuse a partition, including after failed setup or failed cleanup.
    const partition = 'private-hub-' + randomBytes(24).toString('hex');
    const isolated = session.fromPartition(partition, { cache: false });
    if (isolated === session.defaultSession || isolated.isPersistent() || isolated.storagePath !== null) { throw unavailable(); }
    // Never adopt or clear an unexpectedly persistent/default session.
    this.#session = isolated;
    this.configureSessionCallbacks(isolated);
    // Additional defense for network APIs outside ordinary resource loads.
    // Offline emulation and WebRTC IP policy are not an OS network sandbox.
    isolated.enableNetworkEmulation({ offline: true });
    // WebRTC can attempt direct TCP even with offline emulation and UDP
    // disabled. A fixed, unusable loopback proxy supplies no DIRECT fallback;
    // disable Chromium's implicit localhost bypass as well. Verify adoption
    // before any renderer exists instead of assuming proxy parsing succeeded.
    await isolated.setProxy({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:0', proxyBypassRules: '<-loopback>' });
    this.assertCurrent();
    const routes = await Promise.all(['http://127.0.0.1/', 'https://theatrum.invalid/', 'ws://[::1]/', 'wss://theatrum.invalid/']
      .map(url => isolated.resolveProxy(url)));
    if (routes.some(route => route !== 'PROXY 127.0.0.1:0')) { throw unavailable(); }
    this.assertCurrent();
    if (this.#hub) {
      this.#playback = this.createPlayback();
    }
    const handler = this.#hub
      ? createPrivateBrowserProtocolHandler({
        hub: this.#hub, generation: this.#generation!, playback: this.#playback, appDirectory: this.#appDirectory, isCurrent: this.current,
      })
      : this.#recovery
        ? createPrivateRecoveryProtocolHandler({ appDirectory: this.#appDirectory, isCurrent: this.current })
        : this.#conversion
        ? createPrivateConversionProtocolHandler({ appDirectory: this.#appDirectory, isCurrent: this.current })
        : createPrivateUnlockProtocolHandler({ appDirectory: this.#appDirectory, isCurrent: this.current });
    // A generic 404 document can otherwise count as a successful navigation.
    // Validate the app entry before creating a renderer or allowing show().
    const entry = await handler(new Request(PRIVATE_BROWSER_ENTRY_URL, { method: 'HEAD' }));
    if (entry.status !== 200 || entry.headers.get('content-type') !== 'text/html; charset=utf-8') { throw unavailable(); }
    this.assertCurrent();
    await isolated.protocol.handle(THEATRUM_APP_PROTOCOL, handler);
    this.assertCurrent();
    const preload = this.#recovery ? undefined : getPrivateUiPath(this.#conversion ? 'private-conversion-preload.cjs'
      : this.#submitted ? 'private-password-preload.cjs' : 'private-gallery-preload.cjs');
    if (preload) {
      const stat = fs.lstatSync(preload);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.realpathSync.native(preload) !== preload) { throw unavailable(); }
    }
    const window = new BrowserWindow({
      title: this.#recovery ? 'Catalogue recovery — Theatrum Ex Machina' : this.#conversion ? 'Create private copy — Theatrum Ex Machina'
        : this.#submitted ? 'Unlock private hub — Theatrum Ex Machina' : 'Private hub — Theatrum Ex Machina',
      show: false, width: this.#recovery ? 680 : this.#conversion ? 680 : this.#submitted ? 540 : 1200, height: this.#recovery ? 460 : this.#conversion ? 860 : this.#submitted ? 620 : 800,
      minWidth: this.#recovery ? 440 : this.#conversion ? 440 : this.#submitted ? 400 : 600, minHeight: 400,
      webPreferences: {
        session: isolated,
        nodeIntegration: false, nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
        contextIsolation: true, sandbox: true, webSecurity: true, webviewTag: false,
        allowRunningInsecureContent: false, navigateOnDragDrop: false,
        spellcheck: false, devTools: false, disableDialogs: true, enableWebSQL: false,
        v8CacheOptions: 'none', safeDialogs: true,
        ...(this.#recovery ? { javascript: false } : { preload }),
      },
    });
    this.#window = window;
    if (!this.current()) { window.destroy(); throw unavailable(); }
    window.setMenu(null);
    const contents = window.webContents;
    contents.setIgnoreMenuShortcuts(true);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-frame-navigate', event => event.preventDefault());
    contents.on('will-redirect', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.on('page-title-updated', event => event.preventDefault());
    contents.on('render-process-gone', this.onRevoked);
    contents.on('preload-error', this.onRevoked);
    contents.on('unresponsive', this.onRevoked);
    contents.on('destroyed', this.onRevoked);
    contents.on('context-menu', event => event.preventDefault());
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' && input.type !== 'keyUp') { return; }
      // The guard also covers the password prompt, before there is an idle timer.
      if (!this.current() || (this.#idleLock && !this.#idleLock.activity())) { event.preventDefault(); return; }
      const action = privateNativeInputAction(input);
      if (!action) { return; }
      event.preventDefault();
      try {
        if (action === 'paste' || action === 'select-all') { this.nativeEdit(action); }
        else if (action === 'close') { this.retire(); }
        else if (action === 'quit') { app.quit(); }
      } catch { this.retire(); }
    });
    if (this.#hub) {
      // Only native keyboard/mouse activity renews the hub's idle deadline.
      contents.on('before-mouse-event', (event, mouse) => {
        if (!['mouseDown', 'mouseUp', 'mouseWheel'].includes(mouse.type)) { return; }
        if (!this.#idleLock?.activity()) { event.preventDefault(); }
      });
    }
    window.on('closed', this.onRevoked);
    window.on('close', event => {
      if (!this.#retiring) { event.preventDefault(); this.retire(); }
    });
    if (this.#conversion) {
      this.#disposeConversionRequest = registerPrivateConversionRequest({
        contents, isCurrent: this.current, review: this.#conversion.review,
        onCancel: () => this.retire(), onComplete: () => this.retire(),
        start: async (password, allowMissing, onProgress) => {
          try {
            const preparing = this.#conversion!.start(password, allowMissing, onProgress, async () => {
              this.assertCurrent();
              const result = await dialog.showOpenDialog(window, {
                title: 'Create private copy',
                message: 'Choose a folder to contain the encrypted copy. A new “Private hub” subfolder will be created; existing files will not be replaced.',
                buttonLabel: 'Create private copy here',
                properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'], securityScopedBookmarks: false,
              });
              this.assertCurrent();
              if (result.canceled) { return undefined; }
              if (result.filePaths.length !== 1) { throw new Error('The destination folder is unavailable.'); }
              const destination = await privateConversionDestination(result.filePaths[0]);
              this.assertCurrent();
              return destination;
            });
            password = '';
            const prepared = await preparing;
            this.assertCurrent();
            if (!prepared) { return 'cancelled'; }
            this.#prepared!(prepared);
            return 'completed';
          } finally { password = ''; }
        },
      });
    } else if (this.#submitted) {
      this.#disposePasswordRequest = registerPrivatePasswordRequest({
        contents, isCurrent: this.current, onSubmit: this.#submitted, onCancel: () => this.retire(),
        touchIdAvailable: this.#touchIdAvailable, onTouchId: () => this.#submitted!({ method: 'touch-id' }),
      });
    } else if (this.#hub) {
      this.#disposeGalleryRequest = registerPrivateGalleryRequest({
        contents, hub: this.#hub!, generation: this.#generation!, playback: this.#playback, isCurrent: this.current, onLock: () => this.retire(),
        onProtectionChanged: settings => this.#idleLock?.setMinutes(settings.autoLockMinutes) === true,
        confirmPasswordRecovery: async () => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showMessageBox(window, {
            type: 'question', title: 'Finish interrupted password change?',
            message: 'Finish interrupted password change?',
            detail: 'The new password will become active and this private hub will lock. Use the new password to reopen it.',
            buttons: ['Finish password change', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
          });
          this.assertCurrent();
          return !window.isDestroyed() && result.response === 0;
        },
        confirmPlaybackHistoryReset: async (metric, count) => {
          this.assertCurrent();
          if (window.isDestroyed() || (metric !== 'lastPlayed' && metric !== 'timesPlayed')
            || !Number.isSafeInteger(count) || count < 1 || count > 100_000) { throw unavailable(); }
          const label = metric === 'lastPlayed' ? 'Last played' : 'Times played';
          const retained = metric === 'lastPlayed' ? 'Times played' : 'Last played';
          const result = await dialog.showMessageBox(window, {
            type: 'question', title: `Reset ${label}?`,
            message: `Reset ${label} for ${count} ${count === 1 ? 'catalogue entry' : 'catalogue entries'}?`,
            detail: `This resets ${label} only in the current encrypted catalogue. ${retained} and the Record playback history setting will be kept. `
              + 'Encrypted recovery backups and separate copies can retain earlier values.',
            buttons: [`Reset ${label}`, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
          });
          this.assertCurrent();
          return !window.isDestroyed() && result.response === 0;
        },
        chooseUnprotectedCopyDestination: async () => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showSaveDialog(window, {
            title: 'Create unprotected copy',
            message: 'Choose a new folder for the unencrypted catalogue and previews. Existing folders cannot be replaced.',
            defaultPath: 'Unprotected hub', buttonLabel: 'Create copy',
            properties: ['createDirectory', 'dontAddToRecent'], securityScopedBookmarks: false,
          });
          this.assertCurrent();
          if (window.isDestroyed() || result.canceled) { return undefined; }
          return result.filePath || undefined;
        },
        chooseSourceDirectory: async root => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showOpenDialog(window, {
            title: 'Allow source folder access',
            message: 'Allow this saved source folder for video playback, importing and preview regeneration until this hub closes.',
            defaultPath: root, buttonLabel: 'Allow access',
            properties: ['openDirectory', 'noResolveAliases', 'dontAddToRecent'],
            securityScopedBookmarks: false,
          });
          this.assertCurrent();
          if (window.isDestroyed() || result.canceled) { return undefined; }
          return result.filePaths.length === 1 ? result.filePaths[0] : undefined;
        },
        chooseImportVideo: async root => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showOpenDialog(window, {
            title: 'Add videos to private hub',
            message: 'Choose up to 100 videos inside this source folder. Each video’s catalogue entry and generated previews will be encrypted. Original videos stay in place.',
            defaultPath: root, buttonLabel: 'Add videos',
            properties: ['openFile', 'multiSelections', 'noResolveAliases', 'dontAddToRecent'], securityScopedBookmarks: false,
          });
          this.assertCurrent();
          if (window.isDestroyed() || result.canceled) { return undefined; }
          return result.filePaths.length > 0 ? [...result.filePaths] : undefined;
        },
        chooseCustomThumbnail: async () => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showOpenDialog(window, {
            title: 'Choose video thumbnail',
            message: 'Choose one JPEG or PNG image (up to 32 MiB and 32 megapixels). A resized copy without embedded metadata will be encrypted in this hub. The original image stays in place.',
            buttonLabel: 'Use thumbnail', filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }],
            properties: ['openFile', 'noResolveAliases', 'dontAddToRecent'], securityScopedBookmarks: false,
          });
          this.assertCurrent();
          if (window.isDestroyed() || result.canceled) { return undefined; }
          return result.filePaths.length === 1 ? result.filePaths[0] : undefined;
        },
        confirmSourceScan: async (count, more) => {
          this.assertCurrent();
          if (window.isDestroyed() || !Number.isSafeInteger(count) || count < 1 || count > 100 || typeof more !== 'boolean') {
            throw unavailable();
          }
          const result = await dialog.showMessageBox(window, {
            type: 'question', title: 'Import discovered videos?',
            message: `Import ${count} discovered ${count === 1 ? 'video file' : 'video files'}?`,
            detail: 'These files have supported video extensions and are not already in the catalogue. Their contents will be checked during import. '
              + 'Catalogue entries and generated previews will be encrypted. Original videos stay in place.'
              + (more ? '\n\nThis review includes the first 100 new files found. Find new videos again after importing to review more.' : ''),
            buttons: ['Import videos', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
          });
          this.assertCurrent();
          return !window.isDestroyed() && result.response === 0;
        },
        chooseNewSourceDirectory: async () => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showOpenDialog(window, {
            title: 'Add source folder',
            message: 'Save this folder location in the encrypted catalogue. No videos will be scanned or added. Connect the folder or choose Add videos afterward.',
            buttonLabel: 'Add folder',
            properties: ['openDirectory', 'noResolveAliases', 'dontAddToRecent'], securityScopedBookmarks: false,
          });
          this.assertCurrent();
          if (window.isDestroyed() || result.canceled) { return undefined; }
          return result.filePaths.length === 1 ? result.filePaths[0] : undefined;
        },
        chooseSourceLocation: async root => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showOpenDialog(window, {
            title: 'Change source folder location',
            message: 'Choose the new location of this saved source folder. This changes the catalogue location only; no files will be moved.',
            defaultPath: root, buttonLabel: 'Check folder',
            properties: ['openDirectory', 'noResolveAliases', 'dontAddToRecent'], securityScopedBookmarks: false,
          });
          this.assertCurrent();
          if (window.isDestroyed() || result.canceled) { return undefined; }
          return result.filePaths.length === 1 ? result.filePaths[0] : undefined;
        },
        confirmSourceLocation: async (root, videoCount) => {
          this.assertCurrent();
          if (window.isDestroyed()) { throw unavailable(); }
          const result = await dialog.showMessageBox(window, {
            type: 'question', title: 'Save source folder location?',
            message: `Save the new location for ${videoCount} ${videoCount === 1 ? 'video' : 'videos'}?`,
            detail: `${root}\n\nThe referenced files have matching names, relative paths and sizes; contents were not compared. No files will be moved. Connect this folder separately to allow video playback and preview regeneration.`,
            buttons: ['Save location', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
          });
          this.assertCurrent();
          return !window.isDestroyed() && result.response === 0;
        },
      });
    }
    await window.loadURL(PRIVATE_BROWSER_ENTRY_URL);
    this.assertCurrent();
    this.#state = 'open';
  }

  show(): void {
    this.assertCurrent();
    if (this.#state !== 'open' || !this.#window || this.#window.isDestroyed()) { throw unavailable(); }
    this.#window.show();
  }

  close(): Promise<void> { this.retire(); return this.#closed; }

  /** Revoke delivery and destroy decoded renderer state before any await. */
  private retire(): void {
    if (this.#retiring) { return; }
    this.#retiring = true;
    this.#state = 'closed';
    try { this.#recoveryDialogAbort?.abort(); } catch { this.#cleanupFailed = true; }
    try { this.#conversion?.onRetire(); } catch { this.#cleanupFailed = true; }
    let conversionDrain: Promise<void> | undefined;
    try { conversionDrain = this.#disposeConversionRequest?.(); } catch { this.#cleanupFailed = true; }
    this.#disposeConversionRequest = undefined;
    this.#idleLock?.dispose();
    this.#idleLock = undefined;
    this.#signal.removeEventListener('abort', this.onRevoked);
    this.#transitionSignal?.removeEventListener('abort', this.onRevoked);
    powerMonitor.removeListener('suspend', this.onSystemLock);
    powerMonitor.removeListener('lock-screen', this.onSystemLock);
    powerMonitor.removeListener('shutdown', this.onSystemLock);
    let passwordDrain: Promise<void> | undefined;
    try { passwordDrain = this.#disposePasswordRequest?.(); } catch { this.#cleanupFailed = true; }
    this.#disposePasswordRequest = undefined;
    let galleryDrain: Promise<void> | undefined;
    try { galleryDrain = this.#disposeGalleryRequest?.(); } catch { this.#cleanupFailed = true; }
    this.#disposeGalleryRequest = undefined;
    let playbackDrain: Promise<void> | undefined;
    try { playbackDrain = this.#playback?.dispose(); } catch { this.#cleanupFailed = true; }
    this.#playback = undefined;
    let hubDrain: Promise<void> | undefined;
    try { if (this.#hub?.isCurrent(this.#generation!)) { hubDrain = this.#hub.lock(); } }
    catch { this.#cleanupFailed = true; }
    const window = this.#window;
    if (window && !window.isDestroyed()) {
      try { window.hide(); } catch { this.#cleanupFailed = true; }
      // destroy() bypasses beforeunload and never asks the renderer to cooperate.
      try { window.destroy(); } catch { this.#cleanupFailed = true; }
    }
    const isolated = this.#session;
    const cleanup: (() => Promise<unknown>)[] = [() => hubDrain ?? Promise.resolve(),
      () => this.#hubRevokedDrain ?? Promise.resolve(), () => galleryDrain ?? Promise.resolve(),
      () => passwordDrain ?? Promise.resolve(), () => conversionDrain ?? Promise.resolve(),
      () => playbackDrain ?? Promise.resolve(), () => this.#recoveryDialogDrain ?? Promise.resolve()];
    if (isolated) {
      cleanup.push(() => isolated.closeAllConnections(), () => isolated.clearData(),
        () => isolated.clearCache(), () => isolated.clearCodeCaches({}),
        () => isolated.clearAuthCache(), () => isolated.clearHostResolverCache());
    }
    // Invoke each independently: a synchronous throw or rejected cleanup cannot
    // skip the remaining work. Never reuse even a successfully cleared session.
    void Promise.allSettled(cleanup.map(operation => Promise.resolve().then(operation))).then(results => {
      if (results.some(result => result.status === 'rejected')) { this.#cleanupFailed = true; }
      this.#cleanupComplete = true;
      app.removeListener('before-quit', this.onQuit);
      this.releaseAdmission();
      this.#resolveClosed();
    });
  }

  private releaseAdmission(): void {
    // A native destroy failure must not permit another private hub alongside a
    // renderer that may still hold decrypted content. Retain the global slot
    // until a later destroyed/closed event proves that renderer is gone.
    if (!this.#cleanupComplete || (this.#window && !this.#window.isDestroyed())) { return; }
    this.#window = undefined;
    if (this.#nativeMenu) {
      try {
        if (this.#cleanupFailed) { this.#nativeMenu.quarantine(); }
        else { this.#nativeMenu.release(); }
      } catch { this.#cleanupFailed = true; }
      this.#nativeMenu = undefined;
    }
    if (activeBrowser === this) { activeBrowser = undefined; }
  }
}
