import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { hermeticEnv } from '../hermetic-env.mjs';

test('configure a combined Douyin budget without enabling collection, reopen and remove it', async () => {
  test.setTimeout(90000);
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-usage-'));
  const main = resolve(__dirname, '../../desktop/dist/main/main.cjs');
  const launch = () =>
    electron.launch({
      args: [main, `--user-data-dir=${profile}`],
      env: hermeticEnv(),
    });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByTestId('course-card').first().getByTestId('start-session').click();
    await page.evaluate(() => {
      location.hash = '#/more';
    });
    const panel = page.locator('fl-usage-panel');
    await expect(panel.locator('form')).toBeHidden();
    await panel.getByTestId('usage-editor').locator('summary').click();
    await expect(panel.locator('select')).toHaveValue('group:douyin');
    await panel.locator('input[name=minutes]').fill('17');
    await panel.locator('form button').click();
    const row = panel.locator('.item').filter({ hasText: /douyin|抖音/i });
    await expect(row.locator('.amount')).toContainText('17');
    const process = app.process();
    await app.close();
    await expect.poll(() => process.exitCode, { timeout: 15000 }).not.toBeNull();
    app = await launch();
    const reopened = await app.firstWindow();
    await reopened.waitForLoadState('domcontentloaded');
    await reopened.locator('router-outlet').first().waitFor({ state: 'attached' });
    await reopened.evaluate(() => {
      location.hash = '#/more';
    });
    const saved = reopened.locator('fl-usage-panel .item').filter({ hasText: /douyin|抖音/i });
    await expect(saved.locator('.amount')).toContainText('17');
    await saved.locator('button').last().click();
    await expect(saved).toHaveCount(0);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('preview, confirm, revoke and copy a synthetic invitation without enabling collection', async () => {
  test.setTimeout(120000);
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-pair-'));
  const app = await electron.launch({
    args: [resolve(__dirname, '../../desktop/dist/main/main.cjs'), '--user-data-dir=' + profile],
    env: hermeticEnv(),
  });
  try {
    const page = await app.firstWindow();
    await page.getByTestId('course-card').first().getByTestId('start-session').click();
    await app.evaluate(({ ipcMain }) => {
      let sharing = false;
      ipcMain.removeHandler('focusloop:usage:get');
      ipcMain.removeHandler('focusloop:usage:pair');
      ipcMain.handle('focusloop:usage:get', () => ({
        settings: { enabled: true, limits: {} },
        day: '2026-12-31',
        usedMs: {},
        status: 'running',
        connectedBrowsers: [],
        sharing,
      }));
      ipcMain.handle('focusloop:usage:pair', (_, req) => {
        if (req.action === 'preview') return 'douyin';
        sharing = req.action !== 'revoke';
        return req.action === 'invite' ? 'mock-invite' : '';
      });
    });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (value: string) => {
            document.body.dataset.mockCopy = value;
          },
        },
      });
      location.hash = '#/more';
    });
    const panel = page.getByTestId('usage-pair');
    const toggle = panel.locator('summary');
    await toggle.click();
    const code = panel.locator('input[type=password]');
    await code.fill('fake');
    await panel.getByText('Preview scope').click();
    const joinButton = panel.getByRole('button', { name: /Authorize sharing.*Douyin/i });
    await expect(joinButton).toBeVisible();
    await code.fill('changed');
    await expect(joinButton).toHaveCount(0);
    await panel.getByText('Preview scope').click();
    await joinButton.click();
    const revoke = panel.getByRole('button', { name: /Revoke/ });
    await revoke.click();
    await panel.getByPlaceholder('192.168.1.10').fill('192.168.1.12');
    await panel.getByText('Authorize and create code').click();
    await expect(code).toHaveValue('mock-invite');
    await panel.getByText('Copy invitation').click();
    await expect(page.locator('body')).toHaveAttribute('data-mock-copy', 'mock-invite');
    await toggle.click();
    await expect(code).toHaveCount(0);
    await toggle.click();
    await revoke.click();
    await expect(code).toHaveValue('');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
test('legacy rule repair respects cancellation, scope and existing limits while disabled', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-alias-'));
  const app = await electron.launch({
    args: [resolve(__dirname, '../../desktop/dist/main/main.cjs'), '--user-data-dir=' + profile],
    env: hermeticEnv(),
  });
  try {
    const page = await app.firstWindow();
    await page.getByTestId('course-card').first().waitFor();
    const initial = {
      'app:edge.exe': 7,
      'site:v.iesdouyin.com': 15,
      'app:抖音.exe': 5,
      'app:douyin.exe': 20,
    };
    await page.evaluate(async (limits) => {
      await window.focusloop.setUsage({ enabled: false, limits });
      window.confirm = (message) => {
        document.body.dataset.prompt = message;
        return document.body.dataset.accept === 'yes';
      };
      location.hash = '#/more';
    }, initial);
    const settings = () => page.evaluate(async () => (await window.focusloop.getUsage()).settings);
    const row = (text: string) => page.locator('fl-usage-panel .item').filter({ hasText: text });
    await expect(row('抖音.exe').locator('button')).toHaveCount(1);
    const update = row('v.iesdouyin.com').locator('button').first();
    await update.click();
    await expect(page.locator('body')).toHaveAttribute('data-prompt', /douyin\.com/);
    expect(await settings()).toEqual({ enabled: false, limits: initial });
    await page.evaluate(() => {
      document.body.dataset.accept = 'yes';
    });
    await update.click();
    await expect(row('v.iesdouyin.com')).toHaveCount(0);
    await row('edge.exe').locator('button').first().click();
    await expect(page.locator('body')).toHaveAttribute('data-prompt', /msedge\.exe/);
    expect(await page.locator('body').getAttribute('data-prompt')).not.toMatch(/Douyin|抖音/i);
    await expect
      .poll(settings)
      .toEqual({
        enabled: false,
        limits: {
          'app:msedge.exe': 7,
          'site:douyin.com': 15,
          'app:抖音.exe': 5,
          'app:douyin.exe': 20,
        },
      });
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
