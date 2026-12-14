import { Menu, Notification, Tray, app, nativeImage } from 'electron';
import type { AppSettings, DispatchEventResponse } from '@focusloop/shared-types';
import { resumeNoticeCopy, trayCopy } from '@focusloop/shared-types';

/**
 * The companion surfaces, and why they are one mode rather than three features.
 *
 * FocusLoop was built as a window: the resume card is HTML inside it, the clock is drawn in it, and
 * closing it ends the run — the engine, the idle sensor and the tick are all disposed with it. A
 * learner who studies *beside* the app, in a browser or on paper, is then asked to keep a window
 * they are not reading in the foreground, which is asking for the app to be the distraction it
 * exists to remove. The mode answers that with the surfaces an OS gives a background app:
 *
 *  - **closing the window hides it.** The engine keeps running, because the observation it depends
 *    on never needed the window: the system idle sensor samples `powerMonitor`, the extension
 *    reports over the socket, and the tick escalates by time. A close is the learner's, and it
 *    now means "get out of my way", not "stop watching".
 *  - **a tray icon.** The quit that used to be the window's close button lives here, where closing
 *    no longer reaches it, and the window is one click away rather than one Dock-hunt away.
 *  - **a resume notification.** The card itself still lives in the window — the knock on the door
 *    is the notification, and one click opens the door.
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

export interface PresenceControllerOptions {
  /** Every window, looked up when needed, the same way the router looks them up. */
  readonly windows: () => readonly PresenceWindow[];
  /** The stored settings, read rather than cached so a tick can reconcile a change. */
  readonly settings: () => Pick<AppSettings, 'locale' | 'presenceMode'>;
  /** Raises a window without stealing more than the one click the learner already made. */
  readonly surface: () => void;
  /** The tray icon's file, the same one the window uses. */
  readonly iconPath: string;
}

export interface PresenceController {
  /** Brings the surfaces in step with the stored mode; called from the ticker, cheap when idle. */
  reconcile(): void;
  /** Teaches one window what closing means in this mode. Call for every window created. */
  installOn(window: PresenceWindow): void;
  /** Sees every response the windows were already told; fires the notification for a new card. */
  handlePublish(response: DispatchEventResponse): void;
  /** The notification counters, per launch. The experiment reads them; nothing else does. */
  counts(): { readonly shown: number; readonly clicked: number };
  /** Whether the surfaces are in force right now. */
  isActive(): boolean;
  /** Tears the surfaces down and stops intercepting closes. */
  dispose(): void;
}

/** How many resume cards are remembered as already knocked-for. Bounded like the engine's dedupe. */
const NOTIFIED_MEMORY = 50;

/**
 * Starts the presence machinery. The mode is read from the settings on every `reconcile`, so a
 * preference change takes effect within one tick and needs no restart.
 */
export function createPresenceController(options: PresenceControllerOptions): PresenceController {
  let tray: Tray | null = null;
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

  const buildTray = (): Tray | null => {
    const copy = trayCopy(options.settings().locale);
    try {
      const icon = nativeImage.createFromPath(options.iconPath).resize({ width: 16, height: 16 });
      const tray = new Tray(icon);
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: copy.show, click: () => options.surface() },
          { type: 'separator' },
          { label: copy.quit, click: () => app.quit() },
        ]),
      );
      tray.setToolTip(copy.tooltip);
      return tray;
    } catch (error) {
      /*
       * A desktop with no tray (some Linux sessions) is not a broken mode: closing still hides,
       * the notification still knocks, and only the icon-shaped affordance is missing. Reported
       * once per reconcile that tries, never thrown — the ticker calls this.
       */
      console.warn('FocusLoop could not build its tray icon:', error);
      return null;
    }
  };

  const isWindowVisible = (): boolean =>
    options.windows().some((window) => !window.isDestroyed() && window.isVisible());

  const rememberNotified = (checkpointId: string): void => {
    notified.push(checkpointId);
    if (notified.length > NOTIFIED_MEMORY) notified.shift();
  };

  const controller: PresenceController = {
    reconcile: () => {
      if (disposed) return;
      const mode = options.settings().presenceMode;
      if (mode === 'tray' && tray === null) tray = buildTray();
      if (mode === 'window' && tray !== null) {
        tray.destroy();
        tray = null;
      }
    },

    installOn: (window) => {
      const handler = (event: { preventDefault(): void }): void => {
        if (disposed || quitting) return;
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
      if (disposed) return;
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
      if (isWindowVisible()) return;
      if (!Notification.isSupported()) return;
      const copy = resumeNoticeCopy(options.settings().locale);
      try {
        const notice = new Notification({ title: copy.title, body: copy.body });
        notice.on('click', () => {
          /*
           * A click is a gesture, so raising the window takes nothing the learner has not already
           * given: the same rule the second-launch handler holds. The card is mounted and waiting;
           * surfacing the window is all the click has to do.
           */
          clicked++;
          options.surface();
        });
        notice.show();
        shown++;
      } catch (error) {
        // A platform that refuses to show it is not a reason to interrupt anyone. See the reminder.
        console.warn('FocusLoop could not show the resume notification:', error);
      }
    },

    counts: () => ({ shown, clicked }),

    isActive: () => !disposed && options.settings().presenceMode === 'tray',

    dispose: () => {
      if (disposed) return;
      disposed = true;
      tray?.destroy();
      tray = null;
      for (const { window, handler } of installed) {
        if (!window.isDestroyed()) window.off('close', handler);
      }
      installed.clear();
      app.off('before-quit', onBeforeQuit);
    },
  };

  return controller;
}
