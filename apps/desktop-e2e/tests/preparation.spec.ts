import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { hermeticEnv } from '../hermetic-env.mjs';
import { closeElectronApp } from '../support/close-electron-app';

const main = resolve(__dirname, '..', '..', 'desktop', 'dist', 'main', 'main.cjs');

test('preparation starts explicitly, supports restart and cancel, and stops on the first task', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-preparation-'));
  const launch = () =>
    electron.launch({ args: [main, '--user-data-dir=' + profile], env: hermeticEnv() });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    const restart = async () => {
      await closeElectronApp(app);
      app = await launch();
      page = await app.firstWindow();
    };
    const read = () => page.evaluate(() => globalThis.focusloop.getPreparation());
    const time = page.getByTestId('preparation-time');
    await expect(time).toBeVisible();
    const initial = await read();
    expect(initial.link).toBe('off');
    expect(initial.round.minutes).toBe(5);
    expect(initial.round.openedAt).toBe(0);
    expect(initial.round.closedAt).toBe(0);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.hide();
      window.show();
    });
    await restart();
    expect((await read()).round.openedAt).toBe(0);
    await page.getByTestId('preparation-minutes').selectOption('3');
    await page.getByTestId('preparation-next').click();
    await expect(page.getByTestId('preparation-start')).toBeVisible();
    const started = (await read()).round.openedAt;
    expect(started).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.hide();
      window.show();
    });
    await restart();
    await expect(page.getByTestId('preparation-minutes')).toHaveValue('3');
    expect((await read()).round.openedAt).toBe(started);
    await page.getByTestId('preparation-restart').click();
    await expect.poll(async () => (await read()).round.openedAt).toBeGreaterThan(started);
    const restarted = (await read()).round.openedAt;
    expect((await read()).history).toHaveLength(0);
    await page.getByTestId('start-session').first().click();
    await expect(page.getByTestId('preparation-compact')).toBeVisible();
    expect((await read()).round.focusedAt).toBeNull();
    await page.getByTestId('start-task').first().click();
    await expect(page.getByTestId('preparation-compact')).toHaveCount(0);
    const record = (await read()).history[0]!;
    expect(record.openedAt).toBe(restarted);
    expect(record.focusedAt).toBeGreaterThanOrEqual(record.openedAt);
    await page.getByTestId('end-session').click();
    await page.evaluate(() => {
      location.hash = '#/home';
    });
    await page.getByTestId('preparation-history').click();
    await expect(page.getByTestId('preparation-record')).toHaveCount(1);
    await page.getByTestId('preparation-next').click();
    await page.getByTestId('preparation-skip').click();
    await expect(page.getByTestId('preparation-record')).toHaveCount(1);
    await restart();
    expect((await read()).round.closedAt).not.toBeNull();
    await expect(page.getByTestId('preparation-next')).toBeVisible();
    await page.getByTestId('preparation-next').click();
    await page.getByTestId('preparation-start').click();
    await page.getByTestId('preparation-history').click();
    await expect(page.getByTestId('preparation-record')).toHaveCount(2);
    await page.evaluate(() => globalThis.focusloop.setLocale({ locale: 'zh' }));
    await restart();
    await expect(page.getByTestId('preparation-next')).toHaveText('结束专注');
    await page.getByTestId('preparation-next').click();
    await expect(page.getByTestId('preparation-next')).toHaveText('再准备一次');
    await page.getByTestId('preparation-phone').click();
    await expect(page.getByTestId('preparation-pair')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('ready.png') });
    await page.evaluate(() => globalThis.focusloop.deleteAllData({ confirmed: true }));
    await expect.poll(async () => (await read()).history).toEqual([]);
  } finally {
    await closeElectronApp(app);
    rmSync(profile, { recursive: true, force: true });
  }
});
