import { createUsage } from './usage';
import { BrowserWindow, Menu, Notification, app, powerMonitor } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPreparation } from './preparation';
import {
  IPC_CHANNELS,
  PREPARATION_NOTICE,
  REMINDER_COPY,
  coerceLocale,
  detectLocale,
} from '@focusloop/shared-types';
import { LOCALE_KEY } from '@focusloop/agent-core';
import { broadcastTick, registerIpcHandlers } from './ipc/handlers';
import { createSystemReminder } from './reminders/system-reminder';
import { createEventRouter } from './event-router';
import { createService, startBridge } from './service';
import { createPresenceController } from './presence';
import { createPresenceSampler } from './presence-sampler';
import { appIconPath } from './app-icon';
import {
  distractionSensorEnabled,
  startDistractionSensor,
  systemIdleSeconds,
  type DistractionSensor,
} from './distraction-sensor';
import { createMainWindow, isDevelopment } from './window';
import { surfaceWindow } from './window-focus';
import { APP_NAME, configureAppIdentity } from './app-identity';

configureAppIdentity(app);

/** Renderer output lives under dist/renderer/browser. */
const RENDERER_DIRECTORY = join(__dirname, '..', 'renderer', 'browser');
/** Compiled preload script, emitted next to main.cjs. */
const PRELOAD_PATH = join(__dirname, 'preload.cjs');

/** Interval for time-based interruption detection. */
const TICK_INTERVAL_MS = Number(process.env['FOCUSLOOP_TICK_INTERVAL_MS'] ?? 5_000);

async function bootstrap(): Promise<void> {
  app.setAboutPanelOptions({ applicationName: APP_NAME });
  if (process.platform === 'darwin') {
    // The stock development binary still has Electron's bundle name. Use explicit labels
    // for our menu; the Dock/Finder name requires the packaged FocusLoop.app bundle.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: APP_NAME,
          submenu: [
            { role: 'about', label: 'About FocusLoop' },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide', label: 'Hide FocusLoop' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit', label: 'Quit FocusLoop' },
          ],
        },
        { role: 'fileMenu' },
        { role: 'editMenu' },
        { role: 'viewMenu' },
        { role: 'windowMenu' },
      ]),
    );
  }

  const service = createService();
  service.store.setMeta('last_boot_at', new Date().toISOString());

  /*
   * The first run speaks the machine's language.
   *
   * With no locale stored, the default is English — so a Chinese machine would open on an English
   * questionnaire, which is the first thing the learner is asked to read. `app.getLocale()` is the OS
   * answer, and from then on the learner's own choice is what the store holds, because the key is set.
   * A launch that asked not to be detected (the e2e harness) keeps the deterministic default.
   */
  if (
    process.env['FOCUSLOOP_DETECT_LOCALE'] !== '0' &&
    service.store.getMeta(LOCALE_KEY) === null
  ) {
    service.engine.setLocale(detectLocale(app.getLocale()));
  }

  /*
   * The first-run questionnaire is answered for a launch that asks to skip it. Every e2e spec uses a
   * fresh profile, so *every* spec is a first run; the harness sets this and the one spec that exercises
   * the questionnaire clears it. A real launch has no such variable and sees it once, as intended.
   */
  if (process.env['FOCUSLOOP_ONBOARDING'] === '0') {
    service.engine.setOnboarded(true);
  }

  /*
   * Every window, looked up when an event is delivered rather than captured here: the bridge starts
   * before any window exists, and the tick outlives every window the learner closes.
   */
  const router = createEventRouter(service.engine, () => BrowserWindow.getAllWindows());

  /*
   * The companion surfaces, and the sampler that measures whether they change anything (#254's
   * sibling question: not "did the learner leave" but "did the app need to be seen").
   *
   * The controller reads the stored mode on every reconcile, so the preference takes effect within
   * one tick and needs no restart. It observes what the router already publishes — the same
   * responses every window sees, after they see them — because a resume card that exists while no
   * window is visible is the one fact none of the window surfaces can act on.
   */
  const presence = createPresenceController({
    windows: () => BrowserWindow.getAllWindows(),
    settings: () => service.engine.getSettings(),
    session: () => {
      const session = service.engine.getCurrentSession()?.session;
      return session === undefined ? null : { state: session.state, startedAt: session.startedAt };
    },
    surface: () => surfaceWindow(BrowserWindow.getAllWindows()),
    iconPath: appIconPath({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    }),
  });
  const presenceSampler = createPresenceSampler({
    store: service.store,
    now: () => new Date().toISOString(),
  });
  router.onPublish((response) => presence.handlePublish(response));
  presence.reconcile();

  let notice: Notification | null = null;
  const preparation = createPreparation({
    relayHost: process.env['FOCUSLOOP_RELAY_HOST'],
    store: service.store,
    now: Date.now,
    studying: () => {
      const session = service.engine.getCurrentSession()?.session;
      return !!session && (!!session.currentTaskId || session.completedTaskIds.length > 0);
    },
    publish: (view) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.onPreparation, view);
      }
    },
    notify: () => {
      if (!Notification.isSupported()) return;
      notice = new Notification(PREPARATION_NOTICE[service.engine.getSettings().locale]);
      notice.on('click', () => surfaceWindow(BrowserWindow.getAllWindows()));
      notice.show();
    },
    dismiss: () => {
      notice?.close();
      notice = null;
    },
  });
  router.onPublish(({ event }) => {
    if (event.type === 'TASK_STARTED' && typeof event.payload['taskId'] === 'string') {
      void preparation
        .command('focus')
        .catch((error) => console.warn('Could not save focus start:', error));
    }
  });
  const usage = createUsage(service.store, undefined, undefined, undefined, () => {
    if (!Notification.isSupported()) return;
    const zh = service.engine.getSettings().locale === 'zh';
    const alert = new Notification({
      title: 'FocusLoop',
      silent: true,
      body: zh
        ? '今日使用额度只剩一分钟以内，请保存进度。'
        : 'A minute or less remains on a daily limit. Save your work.',
    });
    alert.on('click', () => surfaceWindow(BrowserWindow.getAllWindows()));
    alert.show();
  });
  const sleep = () => usage.setPaused('sleep', true);
  const wake = () => usage.setPaused('sleep', false);
  const lock = () => usage.setPaused('lock', true);
  const unlock = () => usage.setPaused('lock', false);
  powerMonitor.on('suspend', sleep);
  powerMonitor.on('resume', wake);
  powerMonitor.on('lock-screen', lock);
  powerMonitor.on('unlock-screen', unlock);
  const disposeIpc = registerIpcHandlers(
    service,
    router,
    preparation,
    {
      sync: () => presence.reconcile(),
      clear: () => {
        presenceSampler.clear();
        presence.clearCounts();
      },
      log: () => ({
        sessions: presenceSampler.log(),
        ...presence.counts(),
        shortcutRegistered: presence.shortcutRegistered(),
      }),
    },
    usage,
  );
  await startBridge(service, router, usage);

  const isDev = isDevelopment();
  const devServerUrl = process.env['FOCUSLOOP_RENDERER_URL'];

  /*
   * Every window the lifecycle opens is taught what closing means in the current mode. The window
   * itself is created the same way either way; only the close is different, and the controller
   * re-reads the mode on every close so a mid-session preference change is obeyed immediately.
   */
  const openMainWindow = async (): Promise<BrowserWindow> => {
    const window = await createMainWindow({
      isDev,
      rendererDirectory: RENDERER_DIRECTORY,
      preloadPath: PRELOAD_PATH,
      devServerUrl,
    });
    presence.installOn(window);
    window.on('show', preparation.open);
    window.on('restore', preparation.open);
    return window;
  };

  const firstWindow = await openMainWindow();

  /*
   * The app's own source of distraction, on top of the extension's (#254).
   *
   * Started after the first window exists, though it does not need one: the listeners are on `app`,
   * so a window opened later by `activate` is covered by the same subscription.
   */
  const sensor: DistractionSensor = distractionSensorEnabled()
    ? startDistractionSensor(router, {
        initiallyFocused: !firstWindow.isDestroyed() && firstWindow.isFocused(),
        now: () => new Date().toISOString(),
        idleSeconds: systemIdleSeconds,
      })
    : { sample: () => undefined, dispose: () => undefined };

  /*
   * The reminder that fires when the app is not running at all.
   *
   * The platform's scheduler runs this executable with `--reminder-fire` at the chosen time; this keeps
   * that entry in step with the setting. `FOCUSLOOP_SYSTEM_REMINDER=0` (the e2e harness) means "do not
   * touch this machine's scheduler", not "do not remind" — the window's own timer still runs.
   */
  const systemReminder = createSystemReminder({
    enabled: process.env['FOCUSLOOP_SYSTEM_REMINDER'] !== '0',
    platform: process.platform,
    home: homedir(),
    execPath: process.execPath,
    appArgs: app.isPackaged ? [] : process.argv.slice(1, 2),
    plan: () => {
      const settings = service.engine.getSettings();
      return {
        enabled: settings.reminderEnabled,
        time: settings.reminderTime,
        locale: settings.locale,
      };
    },
  });

  const ticker = setInterval(() => {
    /*
     * Sampled before the tick, and that order is the point: an idle report dispatched here sets
     * `idleSince`, and the tick immediately after is what escalates it against the domain's own
     * threshold. Sampling afterwards would delay the learner's interruption by one whole interval.
     */
    sensor.sample();
    try {
      preparation.tick();
    } catch (error) {
      console.warn('FocusLoop could not deliver its preparation reminder:', error);
    }
    void systemReminder.reconcile();
    presence.reconcile();
    /*
     * The foreground sample rides the same heartbeat, and measures the companion's own question:
     * how much of a running session needed this window in front at all.
     */
    presenceSampler.sample(
      service.engine.getCurrentSession()?.session.id ?? null,
      BrowserWindow.getAllWindows().some((window) => !window.isDestroyed() && window.isFocused()),
    );
    broadcastTick(service, router);
  }, TICK_INTERVAL_MS);
  ticker.unref();

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.once('will-quit', () => {
    clearInterval(ticker);
    sensor.dispose();
    presence.dispose();
    presenceSampler.dispose();
    powerMonitor.off('suspend', sleep);
    powerMonitor.off('resume', wake);
    powerMonitor.off('lock-screen', lock);
    powerMonitor.off('unlock-screen', unlock);
    usage.dispose();
    preparation.dispose();
    disposeIpc();
    service.dispose();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void openMainWindow();
    } else {
      surfaceWindow(BrowserWindow.getAllWindows());
    }
  });
}

/*
 * A scheduled reminder is a separate launch, not the app.
 *
 * The platform's scheduler runs this executable with `--reminder-fire`, and nothing else is started — no
 * store, no bridge, no window.
 *
 * The lock is what decides whether this launch should speak. If it fails, another instance is already
 * running, and that window's own timer is the reminder for a time it is open to see (#286); notifying here
 * too would put the same sentence on screen twice within the same half minute. If it succeeds, the app is
 * closed, this is the only thing that can remind the learner, and it is exactly why the entry exists.
 */
if (process.argv.includes('--reminder-fire')) {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
  } else {
    const locale = coerceLocale(process.argv[process.argv.indexOf('--reminder-locale') + 1]);
    void app.whenReady().then(() => {
      const copy = REMINDER_COPY[locale];
      try {
        // Electron's `Notification` takes one options object, unlike the renderer's `(title, options)`.
        new Notification({ title: copy.title, body: copy.body }).show();
      } catch {
        // A platform that refuses to show it is not a reason to leave a process behind.
      }
      app.quit();
    });
  }
} else {
  /*
   * Windows/Linux: a single instance keeps the SQLite file single-writer, and a second launch is a
   * request aimed at the first instance rather than a new one (#5).
   *
   * The lock is taken before anything else runs. It used to be checked at the end of `bootstrap`,
   * by which time the second process had already opened the store, registered IPC and started the
   * bridge — so it died on `EADDRINUSE` for the bridge port before it ever reached the check, and
   * the learner saw an error and no window.
   */
  if (!app.requestSingleInstanceLock()) {
    app.quit();
  } else {
    /*
     * The primary instance's window may not exist yet if the second launch arrives during startup,
     * in which case there is nothing to raise and the first launch is about to show itself anyway.
     *
     * A scheduled reminder also fails the lock — it is the platform delivering a reminder, not a second
     * launch of the app — and raising the window for it would steal focus as a side-effect of a
     * notification the learner has not acted on.
     */
    app.on('second-instance', (_event, argv) => {
      if (argv.includes('--reminder-fire')) return;
      surfaceWindow(BrowserWindow.getAllWindows());
    });

    void app
      .whenReady()
      .then(bootstrap)
      .catch((error: unknown) => {
        console.error('FocusLoop failed to start:', error);
        app.exit(1);
      });
  }
}
