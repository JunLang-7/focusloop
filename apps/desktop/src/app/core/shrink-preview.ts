import { signal } from '@angular/core';
import type { AdaptiveTaskDraft } from '@focusloop/shared-types';

interface ShrinkApi {
  previewShrink(): Promise<AdaptiveTaskDraft | null>;
  confirmShrink(draft: AdaptiveTaskDraft): Promise<boolean>;
}

type Notice = 'focus.noShrink' | 'focus.staleShrink' | 'focus.failedShrink' | 'focus.appliedShrink';

/** Holds a preview until the learner cancels or confirms the displayed adjustment. */
export class ShrinkPreview {
  readonly draft = signal<AdaptiveTaskDraft | null>(null);
  readonly busy = signal(false);
  readonly notice = signal<Notice | null>(null);

  constructor(
    private readonly api: ShrinkApi,
    private readonly current: (draft: AdaptiveTaskDraft) => boolean,
    private readonly refresh: () => Promise<void>,
    private readonly onApplied: (draft: AdaptiveTaskDraft) => void,
  ) {}

  cancel(): void {
    this.draft.set(null);
    this.notice.set(null);
  }

  async preview(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.cancel();
    try {
      const draft = await this.api.previewShrink();
      if (!draft) this.notice.set('focus.noShrink');
      else if (!this.current(draft)) this.notice.set('focus.staleShrink');
      else this.draft.set(draft);
    } catch {
      this.notice.set('focus.failedShrink');
    } finally {
      this.busy.set(false);
    }
  }

  async confirm(): Promise<void> {
    const draft = this.draft();
    if (!draft || this.busy()) return;
    this.cancel();
    this.busy.set(true);
    try {
      const applied = this.current(draft) && (await this.api.confirmShrink(draft));
      await this.refresh();
      if (applied && this.current(draft)) {
        this.onApplied(draft);
        this.notice.set('focus.appliedShrink');
      } else {
        this.notice.set('focus.staleShrink');
      }
    } catch {
      this.notice.set('focus.failedShrink');
    } finally {
      this.busy.set(false);
    }
  }
}
