import { Menu, Notification, Tray, app, globalShortcut, nativeImage } from 'electron';
import type { AppSettings, DispatchEventResponse, LearningState } from '@focusloop/shared-types';
import {
  PRESENCE_SHORTCUT,
  presenceShortcutLabel,
  resumeNoticeCopy,
  trayCopy,
} from '@focusloop/shared-types';

/**
 * The companion surfaces, and why they are one mode rather than three features.
 *
 * FocusLoop was built as a window: the resume card is HTML inside it, the clock is drawn in it, and
 * closing it ended the run — the engine, the idle sensor and the tick were all disposed with it. A
 * learner who studies *beside* the app, in a browser or on paper, was then asked to keep a window
 * they were not reading in the foreground, which is asking for the app to be the distraction it
 * exists to remove. The mode answers that with the surfaces an OS gives a background app:
 *
 *  - **closing the window hides it.** The engine keeps running, because the observation it depends
 *    on never needed the window: the system idle sensor samples `powerMonitor`, the extension
 *    reports over the socket, and the tick escalates by time. A close is the learner's, and it now
 *    means "get out of my way", not "stop watching".
 *  - **a tray icon that carries the state.** The icon is the app's presence; the tooltip says what
 *    the session is doing and for how long, the menu's first line repeats it for anyone who opens
 *    the menu, and macOS gets the same minute count beside the icon. The icon itself stays a
 *    template image: a coloured badge on a menu-bar icon fights the OS's own light/dark treatment
 *    and reads as a third-party status light rather than as this app.
 *  - **a resume notification** — one knock, and on Windows an inline button that opens the window
 *    with the card waiting. The decision stays in the window: a toast button that accepted the
 *    resume on the learner's behalf would be answering a question they have not read yet.
 *  - **one global shortcut** to raise the window from anywhere, because "where is that app" is the
 *    first cost of every recovery, and it is paid before the learner has even read the card.
 *
 * The resume card's own lifecycle is untouched: `ensureResumeArtifacts` builds it exactly as
 * before, latency is still measured from `shownAt`, and accepting it is still the renderer's
 * click. This module only changes *where the learner hears about it*, and it decides nothing: the
 * engine remains the only decider, and a notification that could not be shown is a missed knock,
 * not an error.
 */

/** What the controller needs of a window. `BrowserWindow` satisfies this structurally. */
export interface PresenceWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  on(event: 'close', listener: (event: { preventDefault(): void }) => void): unknown;
  off(event: 'close', listener: (event: { preventDefault(): void }) => void): unknown;
  hide(): void;
}

/** The live session as the tray needs it: what it is doing, and since when. */
export interface PresenceSession {
  readonly state: LearningState;
  readonly startedAt: string;
}

export interface PresenceControllerOptions {
  /** Every window, looked up when needed, the same way the router looks them up. */
  readonly windows: () => readonly PresenceWindow[];
  /** The stored settings, read rather than cached so a tick can reconcile a change. */
  readonly settings: () => Pick<
    AppSettings,
    'locale' | 'presenceMode' | 'presenceShortcut' | 'presenceMuted'
  >;
  /** The running session, or null — the tray's state line and minute count come from it. */
  readonly session: () => PresenceSession | null;
  /** Raises a window without stealing more than the one click the learner already made. */
  readonly surface: () => void;
  /** The tray icon's file, the same one the window uses. */
  readonly iconPath: string;
  /** Milliseconds, injected so a spec can hold the minute count still. */
  readonly now?: () => number;
  /** `process.platform` by default; injected so a spec can drive the Windows-only branch. */
  readonly platform?: string;
}

export interface PresenceController {
  /** Brings the surfaces in step with the stored mode and the session; cheap when idle. */
  reconcile(): void;
  /** Teaches one window what closing means in this mode. Call for every window created. */
  installOn(window: PresenceWindow): void;
  /** Sees every response the windows were already told; fires the notification for a new card. */
  handlePublish(response: DispatchEventResponse): void;
  /** The notification counters and the shortcut's fate, per launch. */
  clearCounts(): void;
  counts(): { readonly shown: number; readonly clicked: number };
  /** Whether the global shortcut is actually registered — another app may already own the keys. */
  shortcutRegistered(): boolean;
  /** Whether the surfaces are in force right now. */
  isActive(): boolean;
  /** Tears the surfaces down, releases the shortcut, and stops intercepting closes. */
  dispose(): void;
}

/** How many resume cards are remembered as already knocked-for. Bounded like the engine's dedupe. */
const NOTIFIED_MEMORY = 50;

/**
 * Starts the presence machinery. The mode is read from the settings on every `reconcile`, so a
 * preference change takes effect within one tick and needs no restart.
 */
export function createPresenceController(options: PresenceControllerOptions): PresenceController {
  const now = options.now ?? (() => Date.now());
  const platform = options.platform ?? process.platform;
  let tray: Tray | null = null;
  // Retry a failed tray only after leaving companion mode.
  let trayUnavailable = false;
  let disposed = false;
  /*
   * Set by `before-quit`, checked by the close interception: `app.quit()` closes windows too, and
   * hiding one on the way out would leave a process that was asked to die still holding a window.
   */
  let quitting = false;
  let shown = 0;
  let clicked = 0;
  const notified: string[] = [];
  const installed = new Set<{
    window: PresenceWindow;
    handler: (event: { preventDefault(): void }) => void;
  }>();

  const onBeforeQuit = (): void => {
    quitting = true;
  };
  app.on('before-quit', onBeforeQuit);

  let requested = '';
  let shortcut = '';
  let generation = 0;
  const configureShortcut = (value = ''): void => {
    const next = value === PRESENCE_SHORTCUT || value === 'CommandOrControl+Shift+Y' ? value : '';
    if (requested === next) return;
    requested = next;
    if (shortcut) globalShortcut.unregister(shortcut);
    shortcut = '';
    if (!next) return;
    try {
      if (
        globalShortcut.register(next, () => {
          if (!disposed && !quitting && shortcut === next) options.surface();
        })
      )
        shortcut = next;
    } catch (error) {
      console.warn('FocusLoop could not register its global shortcut:', error);
    }
  };

  const isWindowVisible = (): boolean =>
    options.windows().some((window) => !window.isDestroyed() && window.isVisible());

  const rememberNotified = (checkpointId: string): void => {
    notified.push(checkpointId);
    if (notified.length > NOTIFIED_MEMORY) notified.shift();
  };

  /** Whole minutes the session has been running, or null when nothing is running. */
  const minutesRunning = (session: PresenceSession | null): number | null => {
    if (session === null) return null;
    const startedAt = Date.parse(session.startedAt);
    if (Number.isNaN(startedAt)) return null;
    return Math.max(0, Math.floor((now() - startedAt) / 60_000));
  };

  /**
   * What the tray should be showing, as one comparable string.
   *
   * The menu is rebuilt only when this changes: a tick every five seconds should not tear down and
   * rebuild a native menu, and the minute count is the only value that moves on its own.
   */
  const statusSignature = (): string => {
    const session = options.session();
    return [
      options.settings().locale,
      shortcut,
      session?.state ?? 'none',
      minutesRunning(session) ?? 'none',
      isWindowVisible() ? 'visible' : 'hidden',
    ].join('|');
  };
  let rendered: string | null = null;

  const renderStatus = (): void => {
    if (tray === null) return;
    const copy = trayCopy(options.settings().locale);
    const session = options.session();
    const minutes = minutesRunning(session);

    if (session === null) {
      tray.setToolTip(copy.tooltip);
      // macOS draws `title` beside the icon; elsewhere there is no such slot, and the tooltip is.
      if (platform === 'darwin') tray.setTitle('');
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: copy.tooltip, enabled: false },
          { type: 'separator' },
          {
            label: copy.show,
            sublabel: shortcut
              ? presenceShortcutLabel(platform).replace(/F$/, shortcut.slice(-1))
              : '',
            click: () => options.surface(),
          },
          { type: 'separator' },
          { label: copy.quit, click: () => app.quit() },
        ]),
      );
      return;
    }

    const state = copy.states[session.state];
    const elapsed = `${minutes ?? 0}m`;
    tray.setToolTip(`${state} · ${elapsed}`);
    if (platform === 'darwin') tray.setTitle(elapsed);
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: `${state} · ${elapsed}`, enabled: false },
        { type: 'separator' },
        {
          label: copy.show,
          sublabel: shortcut
            ? presenceShortcutLabel(platform).replace(/F$/, shortcut.slice(-1))
            : '',
          click: () => options.surface(),
        },
        { type: 'separator' },
        { label: copy.quit, click: () => app.quit() },
      ]),
    );
  };

  const controller: PresenceController = {
    reconcile: () => {
      if (disposed || quitting) return;
      const settings = options.settings();
      configureShortcut(settings.presenceMode === 'tray' ? settings.presenceShortcut : '');
      if (settings.presenceMode !== 'tray') {
        trayUnavailable = false;
        if (tray && !isWindowVisible()) options.surface();
        tray?.destroy();
        tray = null;
        rendered = null;
        return;
      }
      if (trayUnavailable) return;
      try {
        if (!tray) {
          const icon = nativeImage
            .createFromPath(options.iconPath)
            .resize({ width: 16, height: 16 });
          tray = new Tray(icon);
        }
        const signature = statusSignature();
        if (signature === rendered) return;
        renderStatus();
        rendered = signature;
      } catch (error) {
        trayUnavailable = true;
        if (rendered && !isWindowVisible()) options.surface();
        tray?.destroy();
        tray = null;
        rendered = null;
        console.warn('FocusLoop could not build its tray icon:', error);
      }
    },

    installOn: (window) => {
      const handler = (event: { preventDefault(): void }): void => {
        if (disposed || quitting) return;
        controller.reconcile();
        if (!tray || tray.isDestroyed?.()) return;
        if (options.settings().presenceMode !== 'tray') return;
        /*
         * The close becomes a hide. The engine keeps running behind it, which is the whole point:
         * the sensors never needed this window, and a learner who closes it mid-session is saying
         * "not now", not "nothing happened here".
         */
        event.preventDefault();
        window.hide();
      };
      window.on('close', handler);
      installed.add({ window, handler });
    },

    handlePublish: (response) => {
      if (disposed || quitting) return;
      if (options.settings().presenceMode !== 'tray') return;
      const card = response.resumeCard;
      if (card === null) return;
      const checkpointId = card.timing.checkpointId;
      if (notified.includes(checkpointId)) return;
      /*
       * One knock per interruption. Every dispatch until the card is answered carries the same
       * card, so remembering the checkpoint is what keeps the notification from arriving with
       * every event a session produces.
       */
      rememberNotified(checkpointId);
      /*
       * Only when there is nothing visible to show it. A window the learner can see already has the
       * card — the notification would say what is on screen, over the learner's work, which is the
       * interruption this app exists to remove. The hidden window is the companion case, and the
       * notification is its card's only doorbell.
       */
      if (options.settings().presenceMuted || isWindowVisible()) return;
      if (!Notification.isSupported()) return;
      const copy = resumeNoticeCopy(options.settings().locale);
      const trayLabels = trayCopy(options.settings().locale);
      try {
        const notice = new Notification({
          title: copy.title,
          body: copy.body,
          /*
           * Windows toasts take buttons; the other platforms' notifications are a click and nothing
           * more. The button does not answer the card — it opens the window the card is mounted in,
           * because accepting a resume is a decision the learner makes after reading it.
           */
          ...(platform === 'win32'
            ? {
                actions: [{ type: 'button' as const, text: trayLabels.open }],
                closeButtonText: '—',
              }
            : {}),
        });
        const noticeGeneration = generation;
        const open = (): void => {
          /*
           * A click is a gesture, so raising the window takes nothing the learner has not already
           * given: the same rule the second-launch handler holds. The card is mounted and waiting;
           * surfacing the window is all the click has to do.
           */
          if (disposed || quitting) return;
          if (noticeGeneration === generation) clicked++;
          options.surface();
        };
        notice.on('click', open);
        notice.on('action', open);
        notice.show();
        shown++;
      } catch (error) {
        // A platform that refuses to show it is not a reason to interrupt anyone. See the reminder.
        console.warn('FocusLoop could not show the resume notification:', error);
      }
    },

    clearCounts: () => {
      generation++;
      shown = 0;
      clicked = 0;
    },

    counts: () => ({ shown, clicked }),

    shortcutRegistered: () => Boolean(shortcut),

    isActive: () =>
      !disposed && !quitting && tray !== null && options.settings().presenceMode === 'tray',

    dispose: () => {
      if (disposed) return;
      disposed = true;
      tray?.destroy();
      tray = null;
      rendered = null;
      configureShortcut();
      for (const { window, handler } of installed) {
        if (!window.isDestroyed()) window.off('close', handler);
      }
      installed.clear();
      app.off('before-quit', onBeforeQuit);
    },
  };

  return controller;
}
