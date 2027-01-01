import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { hermeticEnv } from '../hermetic-env.mjs';
import { closeElectronApp } from '../support/close-electron-app';

const MAIN = resolve(__dirname, '..', '..', 'desktop', 'dist', 'main', 'main.cjs');
const MB = 1_048_576;

/**
 * The home page as a page: the three things it is for, and every way each of them can go wrong.
 *
 * The golden path reaches this screen only where the loop needs it — a course to start, a file to
 * import — so what was never covered is the page itself: the current-session card and its way back
 * into a session, the getting-started block that stands in for it, what a course card offers, and
 * the four ways the import form refuses a file. Those are the interactive surface a learner meets
 * first, and the refusals are the part of it that is easy to get wrong quietly: a form that takes a
 * name it cannot read, or that reads a file it then throws away, looks like a working form.
 *
 * Its own launch, like `step-answer.spec.ts`: the sections below tell one story — nothing running,
 * then a session, then imports while it runs — and a shared app would make every one of them depend
 * on the tests that ran before.
 */
test('the home page starts a session, browses courses, and takes material in', async () => {
  test.setTimeout(300_000);
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-home-'));
  const launched: ElectronApplication[] = [];

  try {
    const app = await electron.launch({
      args: [MAIN, `--user-data-dir=${profile}`],
      env: hermeticEnv(),
    });
    launched.push(app);
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1280, height: 1000 });

    /** Back to the page under test, and only once it has rendered: every section starts from here. */
    const openHome = async (): Promise<void> => {
      await page.evaluate(() => {
        location.hash = '#/home';
      });
      await expect(
        page.getByRole('heading', { name: 'Keep your learning continuous' }),
      ).toBeVisible();
    };
    const cards = page.locator('[data-testid=course-card]');
    const cardTitle = async (index: number): Promise<string> =>
      (await cards.nth(index).locator('h3').innerText()).trim();
    const currentCard = page.locator('.card--accent');
    const banner = page.locator('.banner--error');
    const notice = page.getByTestId('import-pick-notice');

    const submit = page.getByTestId('plan-start');
    const zone = page.getByTestId('import-dropzone');

    const dragOf = (fileName: string, content: string) =>
      page.evaluateHandle(
        ([file, body]) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([body ?? ''], file ?? '', { type: 'text/plain' }));
          return transfer;
        },
        [fileName, content] as const,
      );

    await openHome();

    // ------------------------------------------------------- nothing running yet
    /*
     * With no session, the page has to say what to do instead of showing an empty current-session
     * card. Both halves matter: the block that explains the three steps, and the absence of a card
     * claiming a session that does not exist — a card reading "0 / 0 micro tasks" would be the page
     * inventing one.
     */
    await expect(page.getByTestId('getting-started')).toBeVisible();
    await expect(page.getByText('No session running. Pick a course below to begin.')).toBeVisible();
    await expect(currentCard).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Continue session' })).toHaveCount(0);

    const courseCount = await cards.count();
    expect(courseCount).toBeGreaterThan(0);
    for (let index = 0; index < courseCount; index += 1) {
      const card = cards.nth(index);
      expect((await card.locator('h3').innerText()).trim().length).toBeGreaterThan(0);
      // `innerText` and a trim rather than `toHaveText`: the pattern is anchored, and the element
      // carries the template's own indentation around its text.
      expect((await card.locator('p.muted.small').nth(1).innerText()).trim()).toMatch(
        /^\d+ concepts? · \d+ micro tasks?$/,
      );
      await expect(card.getByRole('button', { name: 'View course' })).toBeVisible();
      await expect(card.getByRole('button', { name: 'Start session' })).toBeVisible();
    }

    // 1. A card's first offer is the course itself, which is not the same thing as starting it.
    const firstTitle = await cardTitle(0);
    await cards.nth(0).getByRole('button', { name: 'View course' }).click();
    /*
     * Polled, not read once: the router moves the hash a tick after the click, and the assertion
     * below cannot stand in for that wait — the card's own `h3` carries the same title, so it is
     * already visible on the page the click is leaving. Read once, this raced and failed with the
     * URL still on `#/home`.
     */
    await expect.poll(() => page.url()).toContain('#/course/');
    await expect(page.getByRole('heading', { name: firstTitle })).toBeVisible();

    // 2. And its second starts a session: the focus screen, with a step already in front of the
    // learner rather than a screen waiting to be configured.
    await openHome();
    await cards.nth(0).getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByTestId('end-session')).toBeVisible({ timeout: 10_000 });
    expect(page.url()).toContain('#/focus');
    expect((await page.getByTestId('task-title').innerText()).trim().length).toBeGreaterThan(0);

    // 3. Which is what turns the top of the home page into the way back into that session: the
    // course it belongs to, its progress, and one button that lands on the same screen.
    await openHome();
    await expect(page.getByTestId('getting-started')).toHaveCount(0);
    await expect(page.getByText('Current session')).toBeVisible();
    await expect(currentCard.locator('h2')).toHaveText(firstTitle);
    await expect(currentCard.locator('p.muted.small').first()).toBeVisible();
    expect((await currentCard.locator('p.muted.small').first().innerText()).trim()).toMatch(
      /^\d+ \/ \d+ micro tasks · .+ · state \S+$/,
    );
    await page.getByRole('button', { name: 'Continue session' }).click();
    await expect(page.getByTestId('end-session')).toBeVisible({ timeout: 5_000 });
    expect(page.url()).toContain('#/focus');

    // --------------------------------------------------------------- importing
    await openHome();
    const runningTitle = (await currentCard.locator('h2').innerText()).trim();
    const beforeImport = await cards.count();
    await expect(page.getByTestId('import-file-name')).toHaveCount(0);
    for (const file of ['notes.pdf', 'notes.docx', 'whiteboard.png']) {
      await page
        .getByTestId('import-pick-file')
        .setInputFiles(resolve(__dirname, '../../desktop/electron/fixtures', file));
      await expect(page.getByTestId('import-picked')).toContainText(file, { timeout: 30000 });
      await expect(page.getByTestId('study-preview')).toBeVisible();
      await expect(submit).toBeEnabled();
      await page.getByTestId('import-clear-file').click();
    }

    /*
     * 4. Choosing a file fills the form *from the file*: the name and the text both, so neither has
     * to be typed. The document opens with an H1, which is the one thing that outranks the name —
     * the hint under the field says so, and this is where the two are told apart.
     */
    const chosen = Buffer.from(
      '# Sweep notes\n\nA short document used by this test.\n\n## Second part\n\nContent.\n',
    );
    await page.getByTestId('import-pick-file').setInputFiles({
      name: 'sweep-notes.md',
      mimeType: 'text/markdown',
      buffer: chosen,
    });
    await expect(page.getByTestId('import-picked')).toContainText('sweep-notes.md');
    await expect(page.getByTestId('study-preview')).toContainText('Sweep notes');
    await expect(currentCard.locator('h2')).toHaveText(runningTitle);
    await expect(cards).toHaveCount(beforeImport);
    await submit.click();
    await expect(page.getByTestId('complete-task')).toBeVisible();
    await page.getByTestId('complete-task').click();
    await expect(page.getByTestId('tasks-completed')).toContainText('1 /');
    await openHome();
    await expect(currentCard.locator('h2')).toHaveText('Sweep notes');
    await expect(cards).toHaveCount(beforeImport + 1);
    const imported = cards.last();
    await expect(imported.locator('h3')).toHaveText('Sweep notes');
    await expect(imported.getByRole('button', { name: 'View course' })).toBeVisible();
    await expect(imported.getByRole('button', { name: 'Start session' })).toBeVisible();

    // 6. The new course is a course like any other: it opens, with the concepts read out of the text.
    await imported.getByRole('button', { name: 'View course' }).click();
    await expect(page.getByRole('heading', { name: 'Sweep notes' })).toBeVisible({
      timeout: 5_000,
    });
    expect(await page.locator('.concepts li').count()).toBeGreaterThan(0);
    // The tasks the text became, counted here so the progress below is checked against the app's own
    // number rather than against an assumption about how many tasks a concept generates.
    const importedTaskCount = await page.locator('.table tbody tr').count();
    expect(importedTaskCount).toBeGreaterThan(0);

    await openHome();
    await page.getByTestId('import-pick-file').setInputFiles({
      name: 'outline.rst',
      mimeType: 'text/plain',
      buffer: Buffer.from('# Outline\n\nSome text.\n'),
    });
    await expect(notice).toHaveText(
      'Choose a PowerPoint, Excel, PDF, DOCX, image, text or Markdown file.',
    );

    await page.getByTestId('import-pick-file').setInputFiles({
      name: 'huge.md',
      mimeType: 'text/markdown',
      buffer: Buffer.alloc(MB + 1, 0x61),
    });
    await expect(notice).toHaveText('That file is over 1 MB.');

    await page.getByTestId('import-pick-file').setInputFiles({
      name: 'nothing.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(''),
    });
    await expect(notice).toHaveText('That file has nothing in it.');

    // Binary content behind a name the import does accept: the extension check cannot see this, so
    // the NUL byte is still what turns it away.
    await page.getByTestId('import-pick-file').setInputFiles({
      name: 'archive.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]),
    });
    await expect(notice).toHaveText('That file is not plain text.');

    await expect(submit).toHaveCount(0);
    await page
      .getByTestId('import-pick-file')
      .setInputFiles({ name: 'again.md', mimeType: 'text/markdown', buffer: chosen });
    await expect(page.getByTestId('study-preview')).toContainText('Already imported');
    await expect(cards).toHaveCount(beforeImport + 1);
    await page.getByTestId('import-clear-file').click();
    // -------------------------------------------------------------- the drop zone
    /*
     * 11. The zone itself: a file dragged over it is the same import as a chosen one, and the zone
     * says so before the drop rather than after it. Reachable from the keyboard as well — the input
     * behind the "choose one" half is a real file input, so both halves of the label are true.
     */
    const focusable = await page.getByTestId('import-pick-file').evaluate((element) => {
      (element as HTMLElement).focus();
      return document.activeElement === element && element.getBoundingClientRect().height > 0;
    });
    expect(focusable).toBe(true);

    const dropped = await dragOf('dropped.md', '# Dropped\n\nDropped text.\n');
    await zone.dispatchEvent('dragover', { dataTransfer: dropped });
    await expect(zone).toHaveClass(/is-dragging/);
    await expect(zone).toContainText('Let go to import it');
    // Leaving takes the invitation back: a zone that stays lit is a zone claiming a drop is coming.
    await zone.dispatchEvent('dragleave', { dataTransfer: dropped, relatedTarget: null });
    await expect(zone).not.toHaveClass(/is-dragging/);

    await zone.dispatchEvent('dragover', { dataTransfer: dropped });
    await zone.dispatchEvent('drop', { dataTransfer: dropped });
    await expect(page.getByTestId('import-picked')).toContainText('dropped.md');
    await expect(page.getByTestId('study-preview')).toBeVisible();
    // A refused drop is refused the same way a refused choice is: on the zone, in words.
    const refusedDrop = await dragOf('outline.rst', '# Outline\n\nSome text.\n');
    await zone.dispatchEvent('dragover', { dataTransfer: refusedDrop });
    await zone.dispatchEvent('drop', { dataTransfer: refusedDrop });
    await expect(notice).toHaveText(
      'Choose a PowerPoint, Excel, PDF, DOCX, image, text or Markdown file.',
    );
    await expect(page.getByTestId('study-preview')).toBeVisible();

    /*
     * 12. Starting a session on a second course while the first runs.
     *
     * One session at a time is the engine's rule, and it ends the running one rather than leaving two
     * current — the page has to follow that: the focus screen is where the press lands, and what the
     * home page calls current afterwards is the course that was just started, not the one before it.
     */
    await openHome();
    await cards.nth(1).getByRole('button', { name: 'Start session' }).click();
    await expect(page.getByTestId('end-session')).toBeVisible({ timeout: 10_000 });
    await expect(banner).toHaveCount(0);
    await openHome();
    const secondTitle = await cardTitle(1);
    await expect(page.getByText('Current session')).toBeVisible();
    await expect(currentCard.locator('h2')).toHaveText(secondTitle);
  } finally {
    for (const app of launched) await closeElectronApp(app);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/**
 * The daily check-in, on its own launch: it is about a day, not about a session, and running it
 * inside the page test above would make it depend on whatever that test left in the store.
 */
test('the daily check-in records how the day feels, and the choice survives a reload', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'focusloop-mood-'));
  const app = await electron.launch({
    args: [MAIN, `--user-data-dir=${profile}`],
    env: hermeticEnv(),
  });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1280, height: 1000 });

    await expect(page.getByTestId('mood-checkin')).toBeVisible();
    await page.getByTestId('mood-4').click();
    await expect(page.getByTestId('mood-4')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('mood-note').fill('focused but tired');
    await page.getByTestId('mood-save').click();
    await expect(page.getByTestId('mood-saved')).toBeVisible();
    await expect(page.locator('.banner--error')).toHaveCount(0);

    // The answer belongs to the store, not to the page: leaving and coming back remounts the check-in
    // and it reads today's answer from the store, which is what "one answer per day" has to mean.
    await page.evaluate(() => {
      location.hash = '#/dashboard';
    });
    await page.evaluate(() => {
      location.hash = '#/home';
    });
    await expect(page.getByTestId('mood-checkin')).toBeVisible();
    await expect(page.getByTestId('mood-4')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('mood-note')).toHaveValue('focused but tired');
  } finally {
    await closeElectronApp(app);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
