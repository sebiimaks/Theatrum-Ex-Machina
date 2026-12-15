import { Injectable } from '@angular/core';

import {
  isRendererInvokeResult,
  type MainToRendererArgs,
  type MainToRendererChannel,
  type RendererToMainInvokeArgs,
  type RendererToMainInvokeChannel,
  type RendererToMainInvokeResults,
  type TheatrumElectronBridge,
  type TheatrumIpcBridge,
} from '../../../interfaces/electron-bridge';

interface LegacyIpcRendererFacade {
  invoke<C extends RendererToMainInvokeChannel>(
    channel: C, ...args: RendererToMainInvokeArgs[C]
  ): Promise<RendererToMainInvokeResults[C]>;
  on<C extends MainToRendererChannel>(
    channel: C, listener: (event: undefined, ...args: MainToRendererArgs[C]) => void,
  ): () => void;
  send: TheatrumIpcBridge['send'];
}

interface LegacyWebFrameFacade {
  clearCache(): Promise<void>;
  setZoomFactor(factor: number): void;
}

function unavailableElectronApi(): never {
  throw new Error('The Electron desktop API is unavailable in this window.');
}

/**
 * Compatibility facade for the Angular app. It deliberately preserves the
 * existing renderer call shape while routing every operation through the
 * narrow context-isolated preload bridge.
 */
@Injectable()
export class ElectronService {

  private readonly bridge: TheatrumElectronBridge | undefined;

  ipcRenderer: LegacyIpcRendererFacade;
  webFrame: LegacyWebFrameFacade;

  constructor() {
    this.bridge = (globalThis as typeof globalThis & {
      theatrum?: TheatrumElectronBridge;
    }).theatrum;

    this.ipcRenderer = {
      invoke: async <C extends RendererToMainInvokeChannel>(
        channel: C, ...args: RendererToMainInvokeArgs[C]
      ): Promise<RendererToMainInvokeResults[C]> => {
        if (!this.bridge) {
          unavailableElectronApi();
        }
        const result = await this.bridge.ipc.invoke(channel, ...args);
        if (!isRendererInvokeResult(channel, result)) {
          throw new Error('The desktop app returned an invalid response.');
        }
        return result;
      },
      on: (channel, listener) => {
        if (!this.bridge) {
          return () => undefined;
        }
        // Existing Angular listeners expect Electron's event parameter first.
        // Preload removes the privileged event, so preserve its position only.
        return this.bridge.ipc.on(channel, (...args) => listener(undefined, ...args));
      },
      send: (channel, ...args): void => {
        if (!this.bridge) {
          unavailableElectronApi();
        }
        this.bridge.ipc.send(channel, ...args);
      },
    };

    this.webFrame = {
      clearCache: (): Promise<void> => {
        this.bridge?.webFrame.clearCache();
        return Promise.resolve();
      },
      setZoomFactor: (factor: number): void => {
        if (!this.bridge) {
          return;
        }
        this.bridge.webFrame.setZoomFactor(factor);
      },
    };
  }

  get platform(): string {
    return this.bridge?.platform || '';
  }

  async copyText(text: string): Promise<boolean> {
    try {
      if (this.bridge) {
        return await this.bridge.clipboard.writeText(text);
      }
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  getPathForFile(file: File): string {
    if (!this.bridge) {
      unavailableElectronApi();
    }
    return this.bridge.files.getPathForFile(file);
  }

  isElectron = (): boolean => this.bridge?.isElectron === true;
}
