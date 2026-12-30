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
    await expect(saved.locator('button')).toHaveCount(1);
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
