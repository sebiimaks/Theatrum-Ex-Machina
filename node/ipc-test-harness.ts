import type { setUpIpcMessages } from './main-ipc';

// Like Electron, dispatch arbitrary input here so tests can exercise malformed
// requests and partial sender stubs against the real host-side guards.
type TestListener = (event: object, ...args: unknown[]) => unknown;

export function createIpcTestHarness() {
  const listeners = new Map<string, TestListener>();
  const handlers = new Map<string, TestListener>();
  const ipc: Parameters<typeof setUpIpcMessages>[0] = {
    on: (channel, listener) => listeners.set(channel, listener),
    handle: (channel, handler) => handlers.set(channel, handler),
  };
  return { ipc, listeners, handlers };
}
