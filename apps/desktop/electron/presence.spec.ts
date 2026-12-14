import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DispatchEventResponse } from '@focusloop/shared-types';

/*
 * `electron` is mocked for the same reason `distraction-sensor.spec.ts` mocks it: this module is
 * main-process code and there is no Electron runtime under vitest. The doubles capture what the
 * controller does to them — the tray it builds, the notifications it shows, the closes it
 * intercepts — which is exactly the contract under test.
 */
let quitCount = 0;
const appHandlers = new Map<string, () => void>();

class FakeTray {
  static instances: FakeTray[] = [];
  destroyed = false;
  tooltip = '';
  menu: { template: unknown[] } | null = null;

  constructor(public icon: unknown) {
    FakeTray.instances.push(this);
  }

  setContextMenu(menu: { template: unknown[] }): void {
    this.menu = menu;
  }

  setToolTip(tooltip: string): void {
    this.tooltip = tooltip;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

class FakeNotification {
  static supported = true;
  static instances: FakeNotification[] = [];
  readonly clicks = new Map<string, () => void>();
  shown = false;

  constructor(public options: { title: string; body: string }) {
    FakeNotification.instances.push(this);
  }

  on(event: string, handler: () => void): void {
    this.clicks.set(event, handler);
  }

  show(): void {
    this.shown = true;
  }

  static isSupported(): boolean {
    return FakeNotification.supported;
  }
}

vi.mock('electron', () => ({
  app: {
    on: (event: string, handler: () => void) => {
      appHandlers.set(event, handler);
    },
    off: (event: string) => {
      appHandlers.delete(event);
    },
    quit: () => {
      quitCount++;
    },
  },
  Menu: {
    buildFromTemplate: (template: unknown[]) => ({ template }),
  },
  nativeImage: {
    createFromPath: () => ({ resize: () => ({}) }),
  },
  Notification: FakeNotification,
  Tray: FakeTray,
}));

const { createPresenceController } = await import('./presence');

/** A window the spec can close, the way Electron would. */
function fakeWindow() {
  const closeHandlers: ((event: { preventDefault(): void }) => void)[] = [];
  const state = { destroyed: false, visible: true, hiddenCount: 0 };
  return {
    state,
    window: {
      isDestroyed: () => state.destroyed,
      isVisible: () => state.visible,
      on: (_event: 'close', handler: (event: { preventDefault(): void }) => void) => {
        closeHandlers.push(handler);
      },
      off: (_event: 'close', handler: (event: { preventDefault(): void }) => void) => {
        const index = closeHandlers.indexOf(handler);
        if (index >= 0) closeHandlers.splice(index, 1);
      },
      hide: () => {
        state.hiddenCount++;
        state.visible = false;
      },
    },
    /** Presses the window's close button; reports whether the close was allowed to happen. */
    pressClose(): boolean {
      const prevented = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      for (const handler of closeHandlers) handler(prevented);
      return !prevented.prevented;
    },
  };
}

/** One dispatch carrying a pending resume card, the shape the router publishes. */
function resumeResponse(checkpointId: string): DispatchEventResponse {
  return {
    event: {
      id: 'event-1',
      sessionId: 'session-1',
      at: '2026-01-01T00:00:00.000Z',
      type: 'TAB_RETURNED',
      source: 'extension',
      payload: { awayMs: 30_000 },
    },
    state: 'INTERRUPTED',
    checkpoint: null,
    resumeCard: {
      card: {
        variant: 'short',
        gapMs: 30_000,
        refresher: null,
        title: { key: 'resume.title.task', params: {} },
        lastContext: { key: 'resume.context.plain', params: {} },
        completed: [],
        unresolved: [],
        nextAction: { key: 'action.start.next', params: {} },
        currentStep: null,
        estimatedMinutes: 2,
      },
      timing: { checkpointId, shownAt: '2026-01-01T00:00:01.000Z' },
    },
    decision: null,
    interventionId: null,
    rescue: null,
  };
}

/** A response with no card at all — the ordinary dispatch. */
function plainResponse(): DispatchEventResponse {
  return {
    event: {
      id: 'event-2',
      sessionId: 'session-1',
      at: '2026-01-01T00:00:00.000Z',
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 'task-1' },
    },
    state: 'FOCUSED',
    checkpoint: null,
    resumeCard: null,
    decision: null,
    interventionId: null,
    rescue: null,
  };
}

function createHarness(overrides?: { locale?: 'en' | 'zh' }) {
  const settings = {
    locale: overrides?.locale ?? 'en',
    presenceMode: 'window' as 'window' | 'tray',
  };
  const firstWindow = fakeWindow();
  let surfaceCount = 0;
  const controller = createPresenceController({
    windows: () => [firstWindow.window],
    settings: () => settings,
    surface: () => {
      surfaceCount++;
    },
    iconPath: '/icon.png',
  });
  return { settings, firstWindow, surfaceCount: () => surfaceCount, controller };
}

beforeEach(() => {
  FakeTray.instances = [];
  FakeNotification.instances = [];
  FakeNotification.supported = true;
  quitCount = 0;
  appHandlers.clear();
});

describe('the tray follows the stored mode', () => {
  it('builds no tray while the window is the whole surface', () => {
    const { controller } = createHarness();
    controller.reconcile();
    expect(FakeTray.instances).toHaveLength(0);
    expect(controller.isActive()).toBe(false);
  });

  it('builds a tray the moment the companion mode is stored', () => {
    const { controller, settings } = createHarness({ locale: 'zh' });
    controller.reconcile();
    expect(FakeTray.instances).toHaveLength(0);
    settings.presenceMode = 'tray';
    // The preference is read on every reconcile, not cached at construction.
    controller.reconcile();
    expect(FakeTray.instances).toHaveLength(1);
    const tray = FakeTray.instances[0]!;
    expect(tray.destroyed).toBe(false);
    expect(tray.tooltip).toBe('FocusLoop 仍在记录');
    const template = tray.menu?.template as { label: string; click?: () => void }[];
    expect(template[0]?.label).toBe('打开 FocusLoop');
    expect(template[2]?.label).toBe('退出 FocusLoop');
  });

  it('takes the tray away again when the mode returns to the window', () => {
    const { controller, settings } = createHarness();
    settings.presenceMode = 'tray';
    controller.reconcile();
    expect(FakeTray.instances).toHaveLength(1);
    settings.presenceMode = 'window';
    controller.reconcile();
    expect(FakeTray.instances[0]?.destroyed).toBe(true);
    expect(controller.isActive()).toBe(false);
  });

  it('quits from the tray menu, through the app, not through a window', () => {
    const { controller, settings } = createHarness();
    settings.presenceMode = 'tray';
    controller.reconcile();
    const template = FakeTray.instances[0]!.menu?.template as { click?: () => void }[];
    template[2]?.click?.();
    expect(quitCount).toBe(1);
  });
});

describe('closing a window', () => {
  it('is a real close in window mode', () => {
    const { controller, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    expect(firstWindow.pressClose()).toBe(true);
    expect(firstWindow.state.hiddenCount).toBe(0);
  });

  it('becomes a hide in companion mode, and the engine behind it keeps the window', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    expect(firstWindow.pressClose()).toBe(false);
    expect(firstWindow.state.hiddenCount).toBe(1);
  });

  it('reads the mode at close time, so a mid-session change is obeyed at once', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    expect(firstWindow.pressClose()).toBe(false);
    settings.presenceMode = 'window';
    expect(firstWindow.pressClose()).toBe(true);
  });

  it('lets the window go when the app is quitting', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    appHandlers.get('before-quit')?.();
    expect(firstWindow.pressClose()).toBe(true);
    expect(firstWindow.state.hiddenCount).toBe(0);
  });
});

describe('the resume notification', () => {
  it('does not knock while the window is the whole surface', () => {
    const { controller } = createHarness();
    controller.handlePublish(resumeResponse('checkpoint-1'));
    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('knocks once per interruption, with the locale the learner reads', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    firstWindow.state.visible = false;
    controller.handlePublish(resumeResponse('checkpoint-1'));
    // Every dispatch until the card is answered carries the same card; one knock is enough.
    controller.handlePublish(resumeResponse('checkpoint-1'));
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options.title).toBe('Ready to pick it back up?');
    expect(controller.counts()).toEqual({ shown: 1, clicked: 0 });
    // A later interruption is a new checkpoint, and knocks again.
    controller.handlePublish(resumeResponse('checkpoint-2'));
    expect(FakeNotification.instances).toHaveLength(2);
  });

  it('stays quiet when a visible window is already showing the card', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    firstWindow.state.visible = true;
    controller.handlePublish(resumeResponse('checkpoint-1'));
    expect(FakeNotification.instances).toHaveLength(0);
  });

  it('counts nothing when the platform has no notifications', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    firstWindow.state.visible = false;
    FakeNotification.supported = false;
    controller.handlePublish(resumeResponse('checkpoint-1'));
    expect(FakeNotification.instances).toHaveLength(0);
    expect(controller.counts().shown).toBe(0);
  });

  it('a click is a gesture: it counts, and it raises the window', () => {
    const { controller, settings, firstWindow, surfaceCount } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    firstWindow.state.visible = false;
    controller.handlePublish(resumeResponse('checkpoint-1'));
    FakeNotification.instances[0]?.clicks.get('click')?.();
    expect(controller.counts()).toEqual({ shown: 1, clicked: 1 });
    expect(surfaceCount()).toBe(1);
  });

  it('ignores the responses that carry no card at all', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    controller.handlePublish(plainResponse());
    expect(FakeNotification.instances).toHaveLength(0);
  });
});

describe('teardown', () => {
  it('destroys the tray, uninstalls the close interception, and stops listening for quit', () => {
    const { controller, settings, firstWindow } = createHarness();
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    controller.reconcile();
    controller.dispose();
    expect(FakeTray.instances[0]?.destroyed).toBe(true);
    // A close after dispose is an ordinary close, not a hide.
    expect(firstWindow.pressClose()).toBe(true);
    // A quit after dispose still closes windows rather than hiding them.
    appHandlers.get('before-quit')?.();
    expect(firstWindow.pressClose()).toBe(true);
    expect(controller.isActive()).toBe(false);
  });
});
