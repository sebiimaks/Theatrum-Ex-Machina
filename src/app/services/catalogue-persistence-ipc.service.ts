import { Injectable, type OnDestroy } from '@angular/core';

import type { CatalogueSaveResult } from '../../../interfaces/catalogue-session';
import type { FinalObject } from '../../../interfaces/final-object.interface';
import type { SettingsObject } from '../../../interfaces/settings-object.interface';
import { CataloguePersistenceCoordinator } from '../common/catalogue-persistence-coordinator';
import type { CataloguePersistenceHooks } from '../common/catalogue-persistence-coordinator';
import { ElectronService } from '../providers/electron.service';

/** Angular/Electron adapter for catalogue save and close persistence IPC. */
@Injectable({ providedIn: 'root' })
export class CataloguePersistenceIpcService implements OnDestroy {

  private readonly coordinator: CataloguePersistenceCoordinator;

  constructor(private readonly electronService: ElectronService) {
    this.coordinator = new CataloguePersistenceCoordinator({
      onCloseCancelled: (listener): (() => void) => (
        this.electronService.ipcRenderer.on('close-window-cancelled', () => listener())
      ),
      onCloseRequested: (listener): (() => void) => (
        this.electronService.ipcRenderer.on('please-shut-down-ASAP', () => listener())
      ),
      onCloseSaveFailed: (listener): (() => void) => (
        this.electronService.ipcRenderer.on(
          'close-window-save-failed',
          (_event, message?: string) => listener(message),
        )
      ),
      onSaveFailed: (listener): (() => void) => (
        this.electronService.ipcRenderer.on(
          'current-vha-file-save-failed',
          (_event, message?: string) => listener(message),
        )
      ),
      requestClose: (settings, document, deliveryRevision): void => {
        this.electronService.ipcRenderer.send('close-window', settings, document, deliveryRevision);
      },
      saveCatalogue: (document, deliveryRevision): Promise<CatalogueSaveResult> => (
        this.electronService.ipcRenderer.invoke('save-current-vha-file', document, deliveryRevision)
      ),
    });
  }

  connect(hooks: CataloguePersistenceHooks): void {
    this.coordinator.connect(hooks);
  }

  disconnect(): void {
    try {
      this.coordinator.disconnect();
    } catch (error) {
      console.error('Unable to remove a catalogue persistence listener cleanly:', error);
    }
  }

  ngOnDestroy(): void {
    this.disconnect();
  }

  requestClose(settings: SettingsObject, document: FinalObject | null, deliveryRevision: number): void {
    this.coordinator.requestClose(settings, document, deliveryRevision);
  }

  saveCatalogue(document: FinalObject, deliveryRevision: number): Promise<CatalogueSaveResult> {
    return this.coordinator.saveCatalogue(document, deliveryRevision);
  }
}
