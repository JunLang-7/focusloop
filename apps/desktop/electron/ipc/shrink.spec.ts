import { describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type AdaptiveTaskDraft, type FocusLoopApi } from '@focusloop/shared-types';
import type { FocusLoopService } from '../service';
import type { EventRouter } from '../event-router';
import { registerIpcHandlers } from './handlers';
import { IpcValidationError } from './validate';
import '../preload';

const bridge = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, payload: unknown) => Promise<unknown>>();
  return {
    api: {} as FocusLoopApi,
    handlers,
    invoke: (channel: string, payload: unknown) => handlers.get(channel)!({}, payload),
  };
});

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: FocusLoopApi) => Object.assign(bridge.api, api),
  },
  ipcRenderer: { invoke: bridge.invoke },
  ipcMain: {
    handle: bridge.handlers.set.bind(bridge.handlers),
    removeHandler: bridge.handlers.delete.bind(bridge.handlers),
  },
  dialog: {},
}));

const preparation = {
  view: vi.fn(),
  command: vi.fn(),
  reset: vi.fn(),
  open: vi.fn(),
  tick: vi.fn(),
  dispose: vi.fn(),
};

const draft: AdaptiveTaskDraft = {
  operation: 'SHRINK_TASK',
  sessionId: 's1',
  sourceTaskId: 't1',
  conceptId: 'c1',
  sourceEstimatedMinutes: 8,
  estimatedMinutes: 2,
  focus: { source: 'concept-key-point', index: 0, text: 'BST order is preserved.' },
  requiresConfirmation: true,
};

describe('shrink IPC', () => {
  it('passes previews and applied or stale results through the preload', async () => {
    const service = {
      previewShrink: vi.fn((): AdaptiveTaskDraft | null => draft),
      confirmShrink: vi.fn((_draft: AdaptiveTaskDraft) => true),
    };
    const unregister = registerIpcHandlers(
      service as unknown as FocusLoopService,
      {} as EventRouter,
      preparation,
    );
    try {
      await expect(bridge.api.previewShrink()).resolves.toEqual(draft);
      service.previewShrink.mockReturnValue(null);
      await expect(bridge.api.previewShrink()).resolves.toBeNull();
      expect(service.confirmShrink).not.toHaveBeenCalled();
      await expect(bridge.api.confirmShrink(draft)).resolves.toBe(true);
      expect(service.confirmShrink).toHaveBeenCalledWith(draft);
      service.confirmShrink.mockReturnValue(false);
      await expect(bridge.api.confirmShrink(draft)).resolves.toBe(false);
    } finally {
      unregister();
    }
  });

  it('rejects unexpected arguments and malformed drafts before calling the service', async () => {
    const service = { previewShrink: vi.fn(), confirmShrink: vi.fn() };
    const unregister = registerIpcHandlers(
      service as unknown as FocusLoopService,
      {} as EventRouter,
      preparation,
    );
    try {
      await expect(bridge.invoke(IPC_CHANNELS.previewShrink, draft)).rejects.toThrow(
        IpcValidationError,
      );
      for (const invalid of [null, { draft }, { ...draft, requiresConfirmation: false }]) {
        await expect(bridge.invoke(IPC_CHANNELS.confirmShrink, invalid)).rejects.toThrow(
          IpcValidationError,
        );
      }
      expect(service.previewShrink).not.toHaveBeenCalled();
      expect(service.confirmShrink).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });
});
