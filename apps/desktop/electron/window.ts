import { BrowserWindow, app, nativeTheme, screen, shell } from 'electron';
import { join } from 'node:path';
import { appIconPath } from './app-icon';
import {
  WINDOW_MINIMUM,
  readWindowState,
  restoreWindowBounds,
  writeWindowState,
} from './window-bounds';

export interface CreateWindowOptions {
  readonly isDev: boolean;
  readonly rendererDirectory: string;
  readonly preloadPath: string;
  readonly devServerUrl?: string | undefined;
}

const DEFAULT_WINDOW = { width: 1280, height: 840 } as const;

/**
 * Keep the window off the screen, for the e2e harness (`pnpm e2e:quiet`).
 *
 * The suite drives the real renderer, so it needs a real window; it does not need that window in
 * front of whoever is using the machine. Shown normally, every launch takes focus away from the
 * developer for the length of the run. Hidden, the page still loads, paints and answers Playwright
 * (the assertions are DOM-level), and nothing appears in the Dock, the taskbar or Alt-Tab.
 *
 * `backgroundThrottling` is turned off with it: Chromium throttles timers and rendering in a window
 * it believes nobody is looking at, and a suite that waits on a 250 ms tick would then wait on a
 * timer the browser has slowed to once a second. This is a harness knob, like
 * `FOCUSLOOP_DISTRACTION_SENSOR`; it is read once at startup and production never sets it.
 */
const HIDDEN_FOR_E2E = process.env['FOCUSLOOP_E2E_HIDDEN'] === '1';

/** Where the window's own geometry is remembered, beside the database it lives with. */
function windowStatePath(): string {
  return join(app.getPath('userData'), 'window-state.json');
}

/**
 * The renderer is fully isolated: no Node integration, context isolation on,
 * sandbox on, and navigation away from the app is blocked.
 */
export async function createMainWindow(options: CreateWindowOptions): Promise<BrowserWindow> {
  /*
   * Restored before the window exists, not moved afterwards: the geometry has to be right in the first
   * frame, or every launch shows the default size for a moment before jumping. A window with no x/y
   * opens where Electron centres it, which is what an unusable stored position falls back to.
   */
  const statePath = windowStatePath();
  const restored = restoreWindowBounds(
    readWindowState(statePath),
    screen.getAllDisplays().map((display) => display.workArea),
    DEFAULT_WINDOW,
  );

  const icon = appIconPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  });
  // BrowserWindow's icon does not set the macOS Dock icon, especially when running from source.
  if (process.platform === 'darwin') {
    app.dock?.setIcon(icon);
    // A hidden harness run is not a launch the learner should see announced in the Dock.
    if (HIDDEN_FOR_E2E) app.dock?.hide();
  }

  const window = new BrowserWindow({
    width: restored.width,
    height: restored.height,
    ...(restored.x === undefined || restored.y === undefined
      ? {}
      : { x: restored.x, y: restored.y }),
    minWidth: WINDOW_MINIMUM.width,
    minHeight: WINDOW_MINIMUM.height,
    show: false,
    ...(HIDDEN_FOR_E2E ? { focusable: false, skipTaskbar: true } : {}),
    // Follows the OS so the window does not flash the wrong colour before the
    // renderer has painted. An in-app override cannot reach this layer.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#f5f6f8',
    title: 'FocusLoop',
    // The taskbar entry and the Alt-Tab thumbnail, since Windows uses the window's icon when it has
    // one rather than the executable's.
    icon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      // A hidden window is the one case where Chromium would otherwise throttle the page.
      backgroundThrottling: !HIDDEN_FOR_E2E,
    },
  });

  /*
   * Maximising happens here, not straight after construction: `maximize()` *shows* the window if it is
   * not already displayed (Electron's own documentation), which would defeat `show: false` and put a
   * contentless window on screen for the whole renderer load - the flash that `backgroundColor` and
   * this handler exist to prevent.
   */
  window.once('ready-to-show', () => {
    // `maximize()` would show a hidden window (see above), so neither branch runs in harness mode.
    if (HIDDEN_FOR_E2E) return;
    window.show();
    if (restored.maximized) window.maximize();
  });

  /*
   * `getNormalBounds` returns the normal-state rectangle whatever the window's current state - maximised,
   * minimised or fullscreen - and equals `getBounds` in normal state. Recording that unconditionally
   * keeps the stored size independent of what the platform reports for a minimised window, which the
   * `getBounds` documentation does not describe.
   */
  window.once('close', () => {
    writeWindowState(statePath, { ...window.getNormalBounds(), maximized: window.isMaximized() });
  });

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    const allowed = options.devServerUrl;
    const isDevServer = allowed !== undefined && url.startsWith(allowed);
    if (!isDevServer && !url.startsWith('file://')) {
      event.preventDefault();
    }
  });

  if (options.isDev && options.devServerUrl !== undefined) {
    await window.loadURL(options.devServerUrl);
  } else {
    await window.loadFile(join(options.rendererDirectory, 'index.html'));
  }

  return window;
}

export function isDevelopment(): boolean {
  return !app.isPackaged || process.env['FOCUSLOOP_DEV'] === '1';
}
