import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { hermeticEnv } from '../hermetic-env.mjs';

test('a confirmed smaller step survives an offline restart; cancelling leaves the task intact', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-shrink-'));
  const launch = () =>
    electron.launch({
      args: [resolve(__dirname, '../../desktop/dist/main/main.cjs'), `--user-data-dir=${profile}`],
      env: hermeticEnv(),
    });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await page.context().setOffline(true);
    await page.getByTestId('course-card').first().getByTestId('start-session').click();
    await page.getByTestId('start-task').first().click();
    const estimate = '.focus-task--active .focus-task__meta .muted';
    const preview = page.getByRole('button', { name: 'Preview a smaller step' });
    await expect(page.locator(estimate)).toContainText('3');
    await preview.click();
    const card = page.getByTestId('shrink-preview');
    await expect(card.locator('p')).not.toBeEmpty();
    await card.getByRole('button', { name: 'Keep current step' }).click();
    await expect(card).toHaveCount(0);
    await expect(page.locator(estimate)).toContainText('3');
    await preview.click();
    await card.getByRole('button', { name: 'Use smaller step' }).click();
    await expect(page.locator(estimate)).toContainText('2');
    await app.close();
    app = await launch();
    const restored = await app.firstWindow();
    await restored.context().setOffline(true);
    await restored.waitForLoadState('domcontentloaded');
    await restored.locator('.shell').waitFor();
    await restored.evaluate(() => {
      location.hash = '/focus';
    });
    await expect(restored.locator(estimate)).toContainText('2');
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
});
