import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DispatchEventResponse, LearningState } from '@focusloop/shared-types';

/*
 * `electron` is mocked for the same reason `distraction-sensor.spec.ts` mocks it: this module is
 * main-process code and there is no Electron runtime under vitest. The doubles capture what the
 * controller does to them — the tray it builds, the notifications it shows, the closes it
 * intercepts, the shortcut it registers — which is exactly the contract under test.
 */
let quitCount = 0;
const appHandlers = new Map<string, () => void>();
const registrations = new Map<string, () => void>();

class FakeTray {
  static instances: FakeTray[] = [];
  /** A desktop with no tray host refuses the constructor, which is what the controller must survive. */
  static refuse = false;
  destroyed = false;
  tooltip = '';
  title = '';
  menu: { template: FakeMenuItem[] } | null = null;

  constructor(public icon: unknown) {
    if (FakeTray.refuse) throw new Error('no tray host');
    FakeTray.instances.push(this);
  }

  setContextMenu(menu: { template: FakeMenuItem[] }): void {
    this.menu = menu;
  }

  setToolTip(tooltip: string): void {
    this.tooltip = tooltip;
  }

  setTitle(title: string): void {
    this.title = title;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

interface FakeMenuItem {
  readonly label?: string;
  readonly sublabel?: string;
  readonly enabled?: boolean;
  readonly type?: string;
  readonly click?: () => void;
}

class FakeNotification {
  static supported = true;
  static instances: FakeNotification[] = [];
  readonly handlers = new Map<string, () => void>();
  shown = false;

  constructor(
    public options: {
      title: string;
      body: string;
      actions?: readonly { type: string; text: string }[];
      closeButtonText?: string;
    },
  ) {
    FakeNotification.instances.push(this);
  }

  on(event: string, handler: () => void): void {
    this.handlers.set(event, handler);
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
    buildFromTemplate: (template: FakeMenuItem[]) => ({ template }),
  },
  nativeImage: {
    createFromPath: () => ({ resize: () => ({}) }),
  },
  globalShortcut: {
    register: (accelerator: string, handler: () => void) => {
      if (registrations.has(accelerator)) return false;
      registrations.set(accelerator, handler);
      return true;
    },
    unregister: (accelerator: string) => {
      registrations.delete(accelerator);
    },
  },
  Notification: FakeNotification,
  Tray: FakeTray,
}));

const { createPresenceController } = await import('./presence');
const { PRESENCE_SHORTCUT } = await import('@focusloop/shared-types');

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

function createHarness(overrides?: {
  locale?: 'en' | 'zh';
  platform?: string;
  mode?: 'window' | 'tray';
  state?: LearningState;
}) {
  const settings = {
    presenceShortcut: '',
    presenceMuted: false,
    locale: overrides?.locale ?? 'en',
    presenceMode: overrides?.mode ?? ('window' as 'window' | 'tray'),
  };
  const session: { state: LearningState; startedAt: string } | null =
    overrides?.state === undefined
      ? null
      : { state: overrides.state, startedAt: '2026-01-01T00:00:00.000Z' };
  const firstWindow = fakeWindow();
  let surfaceCount = 0;
  const controller = createPresenceController({
    windows: () => [firstWindow.window],
    settings: () => settings,
    session: () => session,
    surface: () => {
      surfaceCount++;
    },
    iconPath: '/icon.png',
    // Seven whole minutes into the session, so the minute count is not a coincidence.
    now: () => Date.parse('2026-01-01T00:07:30.000Z'),
    platform: overrides?.platform ?? 'darwin',
  });
  return { settings, session, firstWindow, surfaceCount: () => surfaceCount, controller };
}

beforeEach(() => {
  FakeTray.instances = [];
  FakeTray.refuse = false;
  FakeNotification.instances = [];
  FakeNotification.supported = true;
  quitCount = 0;
  appHandlers.clear();
  registrations.clear();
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
    const template = tray.menu?.template ?? [];
    expect(template[0]?.label).toBe('FocusLoop 仍在记录');
    expect(template[0]?.enabled).toBe(false);
    expect(template[2]?.label).toBe('打开 FocusLoop');
    expect(template[2]?.sublabel).toBe('');
    expect(template[4]?.label).toBe('退出 FocusLoop');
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

  it('tries once on a desktop with no tray, instead of warning on every tick', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { controller, settings } = createHarness();
    settings.presenceMode = 'tray';
    FakeTray.refuse = true;
    // The ticker calls this every five seconds; a desktop without a tray would otherwise log twice
    // a minute for the life of the process.
    for (let tick = 0; tick < 5; tick++) controller.reconcile();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(controller.isActive()).toBe(false);

    // A learner who switches away and back is asking again, and gets one more try.
    settings.presenceMode = 'window';
    controller.reconcile();
    settings.presenceMode = 'tray';
    controller.reconcile();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('quits from the tray menu, through the app, not through a window', () => {
    const { controller, settings } = createHarness();
    settings.presenceMode = 'tray';
    controller.reconcile();
    const template = FakeTray.instances[0]!.menu?.template ?? [];
    template[4]?.click?.();
    expect(quitCount).toBe(1);
  });
});

describe('the tray carries the session state', () => {
  it('names the state and the minutes, in the tooltip, the menu and the macOS title', () => {
    const { controller, settings } = createHarness({ state: 'FOCUSED' });
    settings.presenceMode = 'tray';
    controller.reconcile();
    const tray = FakeTray.instances[0]!;
    expect(tray.tooltip).toBe('Focused · 7m');
    expect(tray.title).toBe('7m');
    expect(tray.menu?.template[0]?.label).toBe('Focused · 7m');
  });

  it('translates the state, because the menu is read, not parsed', () => {
    const { controller, settings } = createHarness({ locale: 'zh', state: 'INTERRUPTED' });
    settings.presenceMode = 'tray';
    controller.reconcile();
    expect(FakeTray.instances[0]?.menu?.template[0]?.label).toBe('被打断 · 7m');
  });

  it('leaves the macOS title empty when nothing is running, and says so in the menu', () => {
    const { controller, settings } = createHarness();
    settings.presenceMode = 'tray';
    controller.reconcile();
    const tray = FakeTray.instances[0]!;
    expect(tray.title).toBe('');
    expect(tray.tooltip).toBe('FocusLoop is still watching');
    expect(tray.menu?.template[0]?.label).toBe('FocusLoop is still watching');
  });

  it('has no title slot on a platform that does not draw one', () => {
    const { controller, settings } = createHarness({ platform: 'win32', state: 'FOCUSED' });
    settings.presenceMode = 'tray';
    controller.reconcile();
    const tray = FakeTray.instances[0]!;
    expect(tray.title).toBe('');
    // The state still reaches the learner, through the two surfaces Windows does have.
    expect(tray.tooltip).toBe('Focused · 7m');
    expect(tray.menu?.template[0]?.label).toBe('Focused · 7m');
  });

  it('rebuilds only when what it shows changes', () => {
    const { controller, settings, session } = createHarness({ state: 'FOCUSED' });
    settings.presenceMode = 'tray';
    controller.reconcile();
    const tray = FakeTray.instances[0]!;
    const first = tray.menu;
    controller.reconcile();
    // Same signature, same menu object: a five-second tick must not rebuild a native menu.
    expect(tray.menu).toBe(first);
    session!.state = 'INTERRUPTED';
    controller.reconcile();
    expect(tray.menu).not.toBe(first);
    expect(tray.menu?.template[0]?.label).toBe('Interrupted · 7m');
  });
});

describe('the global shortcut', () => {
  it('defaults off, changes keys and releases them on disable and disposal', () => {
    const { controller, settings, surfaceCount } = createHarness({ mode: 'tray' });
    controller.reconcile();
    expect(registrations.size).toBe(0);
    settings.presenceShortcut = PRESENCE_SHORTCUT;
    controller.reconcile();
    registrations.get(PRESENCE_SHORTCUT)!();
    expect(surfaceCount()).toBe(1);
    settings.presenceShortcut = 'CommandOrControl+Shift+Y';
    controller.reconcile();
    expect([...registrations.keys()]).toEqual([settings.presenceShortcut]);
    settings.presenceMode = 'window';
    controller.reconcile();
    expect(registrations.size).toBe(0);
    settings.presenceMode = 'tray';
    controller.reconcile();
    expect(controller.shortcutRegistered()).toBe(true);
    settings.presenceShortcut = '';
    controller.reconcile();
    expect(registrations.size).toBe(0);
    settings.presenceShortcut = PRESENCE_SHORTCUT;
    controller.reconcile();
    expect(controller.shortcutRegistered()).toBe(true);
    controller.dispose();
    expect(registrations.has(PRESENCE_SHORTCUT)).toBe(false);
    expect(controller.shortcutRegistered()).toBe(false);
  });
});

describe('closing a window', () => {
  it('allows close when tray setup fails even with a conflicting shortcut', () => {
    const { controller, settings, firstWindow } = createHarness({ mode: 'tray' });
    const owner = vi.fn();
    registrations.set(PRESENCE_SHORTCUT, owner);
    settings.presenceShortcut = PRESENCE_SHORTCUT;
    FakeTray.refuse = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    controller.installOn(firstWindow.window);
    expect(firstWindow.pressClose()).toBe(true);
    expect(controller.shortcutRegistered()).toBe(false);
    controller.dispose();
    expect(registrations.get(PRESENCE_SHORTCUT)).toBe(owner);
    warn.mockRestore();
  });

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

  it('mutes privately and clears counts without replaying a card', () => {
    const { controller, settings, firstWindow } = createHarness({ mode: 'tray' });
    firstWindow.state.visible = false;
    settings.presenceMuted = true;
    controller.handlePublish(resumeResponse('muted'));
    expect(FakeNotification.instances).toHaveLength(0);
    settings.presenceMuted = false;
    controller.handlePublish(resumeResponse('private-id'));
    const notice = FakeNotification.instances[0]!;
    expect(JSON.stringify(notice.options)).not.toContain('private-id');
    notice.handlers.get('click')?.();
    controller.clearCounts();
    notice.handlers.get('click')?.();
    controller.handlePublish(resumeResponse('private-id'));
    expect(controller.counts()).toEqual({ shown: 0, clicked: 0 });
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
    FakeNotification.instances[0]?.handlers.get('click')?.();
    expect(controller.counts()).toEqual({ shown: 1, clicked: 1 });
    expect(surfaceCount()).toBe(1);
  });

  it('gives Windows a labelled button that opens the window, and does not answer for the learner', () => {
    const { controller, settings, firstWindow, surfaceCount } = createHarness({
      platform: 'win32',
    });
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    firstWindow.state.visible = false;
    controller.handlePublish(resumeResponse('checkpoint-1'));
    const notice = FakeNotification.instances[0]!;
    expect(notice.options.actions).toEqual([{ type: 'button', text: 'Pick it back up' }]);
    // The action raises the window the card is mounted in; accepting stays the learner's click.
    notice.handlers.get('action')?.();
    expect(surfaceCount()).toBe(1);
    expect(controller.counts()).toEqual({ shown: 1, clicked: 1 });
  });

  it('leaves the other platforms a plain click, because they have no buttons', () => {
    const { controller, settings, firstWindow } = createHarness({ platform: 'darwin' });
    controller.installOn(firstWindow.window);
    settings.presenceMode = 'tray';
    firstWindow.state.visible = false;
    controller.handlePublish(resumeResponse('checkpoint-1'));
    expect(FakeNotification.instances[0]?.options.actions).toBeUndefined();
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
