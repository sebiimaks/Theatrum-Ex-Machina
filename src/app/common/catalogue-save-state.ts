import type { CatalogueSaveResult } from '../../../interfaces/catalogue-session';

type SaveCompletion = 'stale' | 'stay' | 'close';

/** One in-flight write per catalogue. Reopening the same path starts a new session. */
export class CatalogueSaveState {
  private pending?: { closeRequested: boolean };
  status = '';

  get saving(): boolean {
    return this.pending !== undefined;
  }

  feedback(hasChanges: boolean): string {
    if (hasChanges && (this.status === 'Saved' || this.status === 'No changes to save')) {
      return 'Unsaved Changes';
    }
    return this.status;
  }

  reset(): void {
    this.pending = undefined;
    this.status = '';
  }

  deferClose(): boolean {
    if (!this.pending) {
      return false;
    }
    this.pending.closeRequested = true;
    return true;
  }

  begin(acknowledge: () => void): (result: CatalogueSaveResult) => SaveCompletion {
    if (this.pending) {
      throw new Error('A catalogue save is already in progress.');
    }
    const write = { closeRequested: false };
    this.pending = write;
    this.status = '';

    return (result) => {
      if (this.pending !== write) {
        return 'stale';
      }
      this.pending = undefined;
      if (result.status !== 'saved') {
        this.status = result.status === 'read-only' ? 'Read only' : 'Save failed: ' + result.error;
        return 'stay';
      }
      acknowledge();
      this.status = 'Saved';
      return write.closeRequested ? 'close' : 'stay';
    };
  }
}
