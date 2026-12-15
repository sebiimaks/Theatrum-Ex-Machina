import * as path from 'node:path';
import { SourceScanIoGate, SourceScanTimeoutError } from './source-scan-io';

// Leave room for other filesystem work and finish a failed check before the next five-second poll.
const probeLimit = 3;
export const sourceProbeTimeoutMs = 4000;

export interface SourceConnectionSource {
  index: number;
  path: string;
}

export interface SourceConnectionSession {
  generation: number;
  cataloguePath: string;
  sources: readonly SourceConnectionSource[];
}

export interface SourceFolderConnectionDependencies {
  captureSession(): SourceConnectionSession | undefined;
  isCurrent(session: SourceConnectionSession, source: SourceConnectionSource): boolean;
  probe(source: SourceConnectionSource, isCurrent: () => boolean): Promise<string | undefined>;
  authorize(
    session: SourceConnectionSession,
    source: SourceConnectionSource,
    canonicalPath: string,
    isCurrent: () => boolean,
  ): Promise<boolean>;
  connectionChanged(
    session: SourceConnectionSession,
    source: SourceConnectionSource,
    connected: boolean,
    canonicalPath?: string,
  ): void;
  reportError(error: unknown): void;
}

interface ObservedConnection {
  connected: boolean;
  canonicalPath?: string;
}

function sameCanonicalPath(left: string | undefined, right: string | undefined): boolean {
  return process.platform === 'win32'
    ? left?.toLocaleLowerCase('en-US') === right?.toLocaleLowerCase('en-US')
    : left === right;
}

function rootKey(source: SourceConnectionSource): string {
  const root = path.resolve(source.path);
  return process.platform === 'win32' ? root.toLocaleLowerCase('en-US') : root;
}

interface Refresh {
  session: SourceConnectionSession;
  controller: AbortController;
  result: Promise<void>;
}

/**
 * Detect source availability without granting filesystem authority itself.
 * The owner supplies the main-process permission review and schedules checks.
 */
export class SourceFolderConnections {
  private readonly io = new SourceScanIoGate(probeLimit, probeLimit);
  private readonly probing = new Set<string>();
  private readonly observed = new Map<string, ObservedConnection>();
  private running?: Refresh;
  private sessionKey?: string;
  private nextRoot = 0;
  private reviewing = false;
  private readonly waiting: ((proceed: boolean) => void)[] = [];

  constructor(private readonly dependencies: SourceFolderConnectionDependencies) {}

  /** Shared by startup and background checks. A timed-out OS call keeps its slot and path. */
  private async probe(
    source: SourceConnectionSource,
    isCurrent: () => boolean,
    signal?: AbortSignal,
  ): Promise<string | undefined> {
    const key = rootKey(source);
    if (this.probing.has(key)) { return undefined; }
    this.probing.add(key);
    let started = false;
    let finished = false;
    const active = () => !finished && !signal?.aborted && isCurrent();
    try {
      return await this.io.run({ isCurrent: active, signal, operationTimeoutMs: sourceProbeTimeoutMs }, async () => {
        started = true;
        try {
          if (active()) { return await this.dependencies.probe(source, active); }
          return undefined;
        } finally {
          this.probing.delete(key);
        }
      });
    } finally {
      finished = true;
      if (!started) { this.probing.delete(key); }
    }
  }

  /** One short budget for all foreground roots. The normal poll retries missed sources. */
  async probePaths(
    paths: readonly string[],
    isCurrent: () => boolean,
    budgetMs = 1500,
  ): Promise<Map<string, string>> {
    const confirmed = new Map<string, string>();
    if (!paths.length || !Number.isFinite(budgetMs) || budgetMs <= 0 || !isCurrent()) { return confirmed; }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), budgetMs);
    const roots = [...new Set(paths)].entries();
    const worker = async (): Promise<void> => {
      while (!signal.aborted && this.io.state.active < probeLimit) {
        if (!isCurrent()) { controller.abort(); return; }
        const next = roots.next();
        if (next.done) { return; }
        const [index, root] = next.value;
        try {
          const canonical = await this.probe({ index, path: root }, isCurrent, signal);
          if (canonical && !signal.aborted && isCurrent()) {
            confirmed.set(root, canonical);
          }
        } catch {
          // Timed out, unavailable or superseded. Never grant access based on an incomplete check.
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(paths.length, probeLimit) }, worker));
      if (!isCurrent()) { confirmed.clear(); }
      return confirmed;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  refresh(): Promise<void> {
    try {
      const captured = this.dependencies.captureSession();
      if (!captured) {
        this.reset();
        return Promise.resolve();
      }
      const previous = this.running?.session;
      const sessionKey = JSON.stringify([captured.generation, captured.cataloguePath]);
      if (sessionKey !== this.sessionKey) {
        this.reset();
        this.sessionKey = sessionKey;
      } else if (previous && previous.sources.length === captured.sources.length
        && captured.sources.every((source, i) => source.index === previous.sources[i].index
          && source.path === previous.sources[i].path)) {
        return this.running.result;
      } else {
        this.cancelRefresh();
      }

      const session = { ...captured, sources: captured.sources.map(source => ({ ...source })) };
      const controller = new AbortController();
      const result = this.checkSources(session, controller.signal)
        .catch((error: unknown) => this.dependencies.reportError(error))
        .finally(() => {
          if (this.running?.controller === controller) { this.running = undefined; }
        });
      this.running = { session, controller, result };
      return result;
    } catch (error) {
      this.dependencies.reportError(error);
      return Promise.resolve();
    }
  }

  /** Invalidate pending work, including a permission dialog still awaiting input. */
  reset(): void {
    this.cancelRefresh();
    this.sessionKey = undefined;
    this.nextRoot = 0;
    this.observed.clear();
  }

  private cancelRefresh(): void {
    this.running?.controller.abort();
    this.running = undefined;
    for (const resume of this.waiting.splice(0)) { resume(false); }
  }

  private async checkSources(session: SourceConnectionSession, signal: AbortSignal): Promise<void> {
    const sourceKeys = new Set<string>();
    // Several entries can share one directory. Give each root only one worker
    // so a stalled directory cannot consume the whole pool or block unrelated roots.
    const roots = new Map<string, SourceConnectionSource[]>();
    for (const source of session.sources) {
      sourceKeys.add(this.sourceKey(source));
      const key = rootKey(source);
      const group = roots.get(key);
      if (group) { group.push(source); } else { roots.set(key, [source]); }
    }
    for (const key of this.observed.keys()) {
      if (!sourceKeys.has(key)) { this.observed.delete(key); }
    }

    const groups = [...roots];
    let remaining = groups.length;
    if (this.nextRoot >= groups.length) { this.nextRoot = 0; }
    const worker = async (): Promise<void> => {
      // When every native slot is still blocked after timeout, wait for the next poll.
      // Do not queue a timer per source or mark unexamined siblings disconnected.
      while (remaining && !signal.aborted && this.io.state.active < probeLimit) {
        // Continue an interrupted poll where it left off, even if the same
        // slow roots become eligible for probing again before every poll.
        const [key, group] = groups[this.nextRoot];
        this.nextRoot = (this.nextRoot + 1) % groups.length;
        remaining--;
        // A previous session may still be using this path. That alone does
        // not establish a disconnection or justify stopping its watcher.
        if (this.probing.has(key)) { continue; }
        for (const source of group) {
          if (signal.aborted) { return; }
          if (this.probing.has(key)) { break; } // An alias timed out with native I/O outstanding.
          await this.checkSource(session, source, signal);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(roots.size, probeLimit) }, worker));
  }

  private async checkSource(
    session: SourceConnectionSession,
    source: SourceConnectionSource,
    signal: AbortSignal,
  ): Promise<void> {
    const current = () => !signal.aborted && this.dependencies.isCurrent(session, source);
    if (!current()) { return; }
    const publish = (canonicalPath?: string) => {
      if (!current()) { return; }
      const key = this.sourceKey(source);
      const previous = this.observed.get(key);
      const connected = Boolean(canonicalPath);
      if (previous?.connected === connected && sameCanonicalPath(previous.canonicalPath, canonicalPath)) { return; }
      this.observed.set(key, { connected, canonicalPath });
      this.dependencies.connectionChanged(session, source, connected, canonicalPath);
    };

    try {
      const canonicalPath = await this.probe(source, current, signal);
      if (!current()) { return; }
      if (!canonicalPath) {
        publish();
        return;
      }

      const previous = this.observed.get(this.sourceKey(source));
      if (previous?.connected) {
        if (sameCanonicalPath(previous.canonicalPath, canonicalPath)) { return; }
        publish();
      }
      if (!current()) { return; }
      const allowed = await this.authorize(session, source, canonicalPath, current);
      if (!current()) { return; }
      if (!allowed) {
        publish();
        return;
      }

      // A removable volume or symlink can change while a dialog is open.
      const confirmed = await this.probe(source, current, signal);
      publish(sameCanonicalPath(canonicalPath, confirmed) ? confirmed : undefined);
    } catch (error) {
      if (current()) {
        // An availability deadline is inconclusive. Reporting it as a
        // disconnect would abort an independently running scan for this root.
        if (!(error instanceof SourceScanTimeoutError)) { publish(); }
        this.dependencies.reportError(error);
      }
    }
  }

  /** Serialize only the review, including any open native dialog from a previous session. */
  private async authorize(
    session: SourceConnectionSession,
    source: SourceConnectionSource,
    canonicalPath: string,
    isCurrent: () => boolean,
  ): Promise<boolean> {
    if (this.reviewing) {
      const proceed = await new Promise<boolean>(resolve => this.waiting.push(resolve));
      if (!proceed) { return false; }
    }
    this.reviewing = true;
    try {
      return isCurrent() && await this.dependencies.authorize(session, source, canonicalPath, isCurrent);
    } finally {
      const next = this.waiting.shift();
      this.reviewing = Boolean(next);
      next?.(true);
    }
  }

  private sourceKey(source: SourceConnectionSource): string {
    return JSON.stringify([source.index, source.path]);
  }
}
