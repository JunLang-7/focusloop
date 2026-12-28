import type { AdaptiveTaskDraft } from '@focusloop/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { ShrinkPreview } from './shrink-preview';

const draft: AdaptiveTaskDraft = {
  operation: 'SHRINK_TASK',
  sessionId: 'session',
  sourceTaskId: 'task',
  conceptId: 'concept',
  sourceEstimatedMinutes: 5,
  estimatedMinutes: 2,
  focus: { source: 'material-sentence', text: 'Read this sentence.' },
  requiresConfirmation: true,
};

function setup() {
  const api = {
    previewShrink: vi.fn<() => Promise<AdaptiveTaskDraft | null>>().mockResolvedValue(draft),
    confirmShrink: vi.fn().mockResolvedValue(true),
  };
  const refresh = vi.fn().mockResolvedValue(undefined);
  const current = vi.fn().mockReturnValue(true);
  return { api, refresh, current, flow: new ShrinkPreview(api, current, refresh) };
}

describe('ShrinkPreview', () => {
  it('allows cancellation without applying or refreshing', async () => {
    const { flow, api, refresh } = setup();
    await flow.preview();
    expect(flow.draft()).toBe(draft);
    flow.cancel();
    await flow.confirm();
    expect(api.confirmShrink).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'consumes the reviewed draft once and refreshes for applied=%s',
    async (applied) => {
      const { flow, api, refresh } = setup();
      api.confirmShrink.mockResolvedValue(applied);
      await Promise.all([flow.preview(), flow.preview()]);
      expect(api.previewShrink).toHaveBeenCalledTimes(1);
      expect(api.confirmShrink).not.toHaveBeenCalled();
      await Promise.all([flow.confirm(), flow.confirm()]);
      expect(api.confirmShrink).toHaveBeenCalledTimes(1);
      expect(api.confirmShrink).toHaveBeenCalledWith(draft);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(flow.draft()).toBeNull();
      expect(flow.notice()).toBe(applied ? 'focus.appliedShrink' : 'focus.staleShrink');
    },
  );

  it('rejects a local task change before confirmation', async () => {
    const { flow, api, current } = setup();
    await flow.preview();
    current.mockReturnValue(false);
    await flow.confirm();
    expect(api.confirmShrink).not.toHaveBeenCalled();
    expect(flow.notice()).toBe('focus.staleShrink');
  });

  it('allows retry after missing previews and errors', async () => {
    const { flow, api } = setup();
    api.previewShrink.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error());
    await flow.preview();
    expect(flow.notice()).toBe('focus.noShrink');
    await flow.preview();
    expect(flow.notice()).toBe('focus.failedShrink');
    await flow.preview();
    expect(flow.draft()).toBe(draft);
    expect(flow.notice()).toBeNull();
  });
});
