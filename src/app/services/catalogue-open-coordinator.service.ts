import { Injectable, type OnDestroy, signal } from '@angular/core';

import {
  CatalogueOpenCoordinator,
  type CatalogueOpenCoordinatorHooks,
} from '../common/catalogue-open-coordinator';
import { ElectronService } from '../providers/electron.service';

/**
 * Angular/Electron adapter for the pure catalogue-open state machine.
 */
@Injectable({ providedIn: 'root' })
export class CatalogueOpenCoordinatorService implements OnDestroy {

  private readonly opening = signal(false);
  readonly isOpening = this.opening.asReadonly();
  private readonly coordinator: CatalogueOpenCoordinator;
  private ipcDisposers: (() => void)[] = [];

  constructor(private readonly electronService: ElectronService) {
    this.coordinator = new CatalogueOpenCoordinator({
      acknowledgeExternalRequest: (): void => {
        this.electronService.ipcRenderer.send('catalogue-open-request-consumed');
      },
      loadCatalogue: (fullPath, currentCatalogue, intent, deliveryRevision): void => {
        this.electronService.ipcRenderer.send(
          'load-this-vha-file',
          fullPath,
          currentCatalogue,
          intent,
          deliveryRevision,
        );
        // Keep the sent snapshot stable until the new hub arrives or the
        // request is cancelled. Scanner deliveries are checked by main.
        this.opening.set(true);
      },
      markRendererStartupComplete: (): void => {
        this.electronService.ipcRenderer.send('renderer-startup-complete');
      },
    });
  }

  connect(hooks: CatalogueOpenCoordinatorHooks): void {
    this.disconnect();
    this.coordinator.connect(hooks);
    this.ipcDisposers = [
      this.electronService.ipcRenderer.on(
        'open-catalogue-from-system',
        (_event, fullPath: string) => this.requestOpen(fullPath, true),
      ),
      this.electronService.ipcRenderer.on(
        'catalogue-open-request-finished',
        () => this.finishOpen(),
      ),
    ];
  }

  disconnect(): void {
    this.opening.set(false);
    this.ipcDisposers.forEach((dispose: () => void) => dispose());
    this.ipcDisposers = [];
    this.coordinator.disconnect();
  }

  finishOpen(): void {
    this.opening.set(false);
    this.coordinator.finishOpen();
  }

  markRendererStartupComplete(): void {
    this.coordinator.markRendererStartupComplete();
  }

  ngOnDestroy(): void {
    this.disconnect();
  }

  requestOpen(fullPath: string, acknowledgeExternalRequest = false): void {
    this.coordinator.requestOpen(fullPath, acknowledgeExternalRequest);
  }

  setSaving(saving: boolean): void {
    this.coordinator.setSaving(saving);
  }

  setBackupNoticeOpen(open: boolean): void {
    this.coordinator.setBackupNoticeOpen(open);
  }
}
