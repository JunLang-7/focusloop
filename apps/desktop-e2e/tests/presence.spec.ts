/* eslint-disable no-empty-pattern -- Electron uses no browser fixtures; screenshots use testInfo. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { hermeticEnv } from '../hermetic-env.mjs';
import { openSidebar } from '../support/sidebar';
import { fireDemoEvent } from '../demo-events.mjs';

const MAIN = resolve(__dirname, '..', '..', 'desktop', 'dist', 'main', 'main.cjs');

/**
 * The companion experiment, driven the way the learner would live it.
 *
 * The unit suite covers the controller against doubles; this spec is the question only the real
 * app can answer — whether a session *runs* with its window gone. The sensors never needed the
 * window (that is why they were built the way they were), so the claim is not that detection
 * survives by luck, but that closing the window no longer tears down the machinery behind it, and
 * that a resume card born while nobody is looking still reaches the learner through the
 * notification instead of waiting inside a window that is not on any screen.
 *
 * The tick is fast here (250 ms) because the spec toggles the mode and waits for the tray to
 * appear; the learner's own 5-second tick reconciles just as surely, only more slowly.
 */
async function launch(profile: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${profile}`],
    env: { ...hermeticEnv(), FOCUSLOOP_TICK_INTERVAL_MS: '250' },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await page.setViewportSize({ width: 1280, height: 900 });
  return { app, page };
}

/** Starts the built-in course and its first micro task — the two in-window clicks every session begins with. */
async function startSession(page: Page): Promise<void> {
  await page.getByTestId('course-card').first().getByTestId('start-session').click();
  await page.getByTestId('start-task').first().click();
}

/**
 * Flips the companion preference through the settings surface, the way the learner would.
 *
 * The mode is asserted rather than toggled blind: a switch that is
 * already on would otherwise be turned off by this click and the spec would test the reverse.
 */
async function choosePresenceMode(page: Page, mode: 'tray' | 'window'): Promise<void> {
  await openSidebar(page);
  await page.getByTestId('nav-settings').click();
  await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
  const toggle = page.getByTestId('presence-toggle');
  // Asked first, then switched only if needed: a switch that is already in the wanted position
  // would otherwise be flipped by this helper into the opposite one.
  if ((await toggle.getAttribute('aria-checked')) !== String(mode === 'tray')) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-checked', String(mode === 'tray'));
  await page.getByTestId('settings-close').click();
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
}

/** The presence log, read the way the readout reads it. */
function presenceLog(page: Page) {
  return page.evaluate(async () => {
    const log = await globalThis.focusloop.getPresenceLog();
    const session = await globalThis.focusloop.getCurrentSession();
    const mine = log.sessions.filter(
      (record) => session !== null && record.sessionId === session.session.id,
    );
    return { ...log, mine };
  });
}

test('closing the window hides it in companion mode, and the run carries on without it', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-presence-'));
  const { app, page } = await launch(profile);
  try {
    await startSession(page);

    // Whether this machine can show a notification at all is a fact about the OS, not the wiring.
    await choosePresenceMode(page, 'tray');
    const notificationsSupported = await app.evaluate(({ Notification }) =>
      Notification.isSupported(),
    );

    /*
     * The learner closes the window — the same gesture that used to end the run. What must happen
     * is a hide: the window is not destroyed, and the machinery behind it (IPC, engine, tick) is
     * still answering.
     */
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.close();
    });
    const afterClose = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return {
        exists: window !== undefined,
        destroyed: window?.isDestroyed() ?? true,
        visible: window?.isVisible() ?? false,
      };
    });
    expect(afterClose.exists).toBe(true);
    expect(afterClose.destroyed).toBe(false);
    expect(afterClose.visible).toBe(false);
    await expect
      .poll(() =>
        page.evaluate(() => globalThis.focusloop.getSettings().then((s) => s.presenceMode)),
      )
      .toBe('tray');

    /*
     * The interruption, arriving the way it arrives for a learner who studies beside the app: with
     * no window to blur. The simulator is the extension's stand-in, and the card it produces has
     * to reach the learner some other way — the notification.
     */
    await fireDemoEvent(page, 'distraction');
    await fireDemoEvent(page, 'return');

    const card = await page.evaluate(async () => {
      const session = await globalThis.focusloop.getCurrentSession();
      if (session === null) throw new Error('the session died with the window');
      return globalThis.focusloop.getResumeCard(session.session.id);
    });
    expect(card).not.toBeNull();

    await expect
      .poll(async () => (await presenceLog(page)).shown)
      .toBe(notificationsSupported ? 1 : 0);

    /*
     * The measurement the mode exists for: most of this session's observed time needed no window
     * in front at all. The claim has a precondition the spec must wait for rather than assume —
     * the sampler has to have *observed* windowless time before a ratio can say anything. The
     * first credited interval is still the focused one before the close, so reading immediately
     * would compare a ratio of exactly 1 and prove nothing.
     */
    await expect
      .poll(async () => {
        const log = await presenceLog(page);
        const live = log.mine[0];
        return live === undefined ? 0 : live.observedMs - live.focusedMs;
      })
      .toBeGreaterThan(0);

    const log = await presenceLog(page);
    expect(log.mine[0]!.focusedMs).toBeLessThan(log.mine[0]!.observedMs);

    /*
     * The card is answered from the hidden window's own API — the same IPC the visible card's
     * Continue button calls — and the run resumes exactly as it does in the golden path.
     */
    const decision = await page.evaluate(async () => {
      const session = await globalThis.focusloop.getCurrentSession();
      const card = await globalThis.focusloop.getResumeCard(session!.session.id);
      if (card === null) throw new Error('no card to answer');
      return globalThis.focusloop.acceptResume({ checkpointId: card.timing.checkpointId });
    });
    expect(decision.state).toBe('RESUMING');
    expect(decision.timing.resumeLatencyMs).not.toBeNull();
    // No screenshot here: the window is hidden, and a hidden window paints nothing.
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('offline smaller step survives tray interruption, visible resume and restart', async () => {
  test.setTimeout(60_000);
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-presence-shrink-'));
  let { app, page } = await launch(profile);
  try {
    await page.context().setOffline(true);
    await startSession(page);
    const active = () => page.locator('.focus-task--active');
    const estimate = () => active().locator('.focus-task__meta .muted');
    const current = () => page.evaluate(() => globalThis.focusloop.getCurrentSession());
    await expect(estimate()).toContainText(/\b3\b/);
    const session = (await current())!.session;
    expect(session.currentTaskId).toBeTruthy();
    const identity = { id: session.id, currentTaskId: session.currentTaskId };
    await page.getByRole('button', { name: 'Preview a smaller step' }).click();
    const preview = page.getByTestId('shrink-preview');
    const shorter = (await preview.locator('p').innerText()).trim();
    expect(shorter).toBeTruthy();
    await expect(active().locator('.focus-task__instructions')).not.toHaveText(shorter);
    await preview.getByRole('button', { name: 'Use smaller step' }).click();

    async function verifyStep(stage: string): Promise<void> {
      await expect(estimate()).toContainText(/\b2\b/);
      await expect(active().locator('.focus-task__instructions')).toHaveText(shorter);
      expect((await current())?.session).toMatchObject(identity);
      const clock = page.locator('.focus-clock__value');
      await expect(clock).toBeVisible();
      expect.soft(await clock.innerText(), stage).toMatch(/^0?(?:2:00|1:[0-5]\d)$/);
    }

    await verifyStep('clock after shrink');
    await choosePresenceMode(page, 'tray');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    const visible = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible());
    await expect.poll(visible).toBe(false);
    await fireDemoEvent(page, 'distraction');
    await fireDemoEvent(page, 'return');
    await expect
      .poll(() => page.evaluate((id) => globalThis.focusloop.getResumeCard(id), identity.id))
      .not.toBeNull();
    expect(await visible()).toBe(false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());
    await expect.poll(visible).toBe(true);
    const resume = page.getByTestId('resume-continue');
    await resume.click();
    await expect(resume).toBeHidden();
    await verifyStep('clock after resume');

    // Let Playwright close the window without sending it back to the tray.
    await choosePresenceMode(page, 'window');
    await app.close();
    ({ app, page } = await launch(profile));
    await page.context().setOffline(true);
    await page.locator('.shell').waitFor();
    await openSidebar(page);
    await page.getByTestId('nav-focus').click();
    await verifyStep('clock after restart');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('closing the window is still the end of it in window mode', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-presence-window-'));
  const { app, page } = await launch(profile);
  try {
    await startSession(page);
    expect((await page.evaluate(() => globalThis.focusloop.getSettings())).presenceMode).toBe(
      'window',
    );
    // Listen before closing: Windows may exit before another main-process evaluation.
    const child = app.process();
    const closed = page.waitForEvent('close');
    await app.evaluate(({ BrowserWindow }) => {
      setImmediate(() => BrowserWindow.getAllWindows()[0]?.close());
    });
    await closed;
    expect(page.isClosed()).toBe(true);
    if (process.platform !== 'darwin') {
      await expect.poll(() => child.exitCode).toBe(0);
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('a visible window answers the card itself, so the notification stays quiet', async ({}, testInfo) => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-presence-visible-'));
  const { app, page } = await launch(profile);
  try {
    await startSession(page);
    await choosePresenceMode(page, 'tray');

    await fireDemoEvent(page, 'distraction');
    await fireDemoEvent(page, 'return');

    // The card is on screen in the window; a notification would say what the learner can already see.
    const resume = page.getByRole('region', { name: 'Resume where you left off', exact: true });
    await expect(resume).toBeVisible();
    const log = await presenceLog(page);
    expect(log.shown).toBe(0);
    await page.screenshot({ path: testInfo.outputPath('companion-visible.png') });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('the readout reports the measurement, and the shortcut is registered with the OS', async ({}, testInfo) => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-presence-readout-'));
  const { app, page } = await launch(profile);
  try {
    await startSession(page);
    expect((await presenceLog(page)).shortcutRegistered).toBe(false);
    await choosePresenceMode(page, 'tray');
    await page.getByTestId('nav-settings').click();
    const shortcut = page.getByTestId('presence-shortcut-select');
    await expect(shortcut).toHaveValue('');
    await shortcut.selectOption('CommandOrControl+Shift+F');
    await expect.poll(async () => (await presenceLog(page)).shortcutRegistered).toBe(true);
    await page.getByTestId('settings-close').click();

    /*
     * The shortcut's registration is asked of the OS rather than of the app: a boolean the app
     * stores about itself would be true even when another application has taken the keys.
     */
    const registered = await app.evaluate(
      ({ globalShortcut }, accelerator) => globalShortcut.isRegistered(accelerator),
      'CommandOrControl+Shift+F',
    );
    expect(registered).toBe(true);

    const log = await page.evaluate(() => globalThis.focusloop.getPresenceLog());
    expect(log.shortcutRegistered).toBe(true);

    /*
     * The panel reads once, when it opens — so the record has to exist before it is opened. The
     * sampler's first tick is what starts one; polling the seam is how the spec waits for it
     * instead of sleeping.
     */
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => globalThis.focusloop.getPresenceLog())).sessions.length,
      )
      .toBeGreaterThan(0);

    // The panel is where the ratio and the counters are read, so it is driven like any other screen.
    await page.evaluate(() => {
      location.hash = '#/more';
    });
    await page.getByTestId('more-reports').locator('summary').click();
    await expect(page.getByTestId('presence-section')).toBeVisible();
    await expect(page.getByTestId('presence-sessions')).toContainText('1');
    await expect(page.getByTestId('presence-notifications')).toBeVisible();
    await expect(page.getByTestId('presence-shortcut')).toContainText('F');
    await page.screenshot({ path: testInfo.outputPath('presence-readout.png') });
    await openSidebar(page);
    await page.getByTestId('nav-settings').click();
    await shortcut.selectOption('');
    await expect.poll(async () => (await presenceLog(page)).shortcutRegistered).toBe(false);
    await page.getByTestId('presence-muted').check();
    await expect
      .poll(() =>
        page.evaluate(async () => (await globalThis.focusloop.getSettings()).presenceMuted),
      )
      .toBe(true);
    await page.getByTestId('presence-clear').click();
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
