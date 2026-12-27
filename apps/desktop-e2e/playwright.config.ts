import { defineConfig } from '@playwright/test';

/**
 * Specs that read the window itself, not only the page inside it.
 *
 * `pnpm e2e:quiet` launches the app with its window hidden so a run does not take over the
 * developer's screen. That is honest for every assertion about the DOM, and dishonest for the three
 * specs below: they assert OS-level visibility, focus and restored geometry, which a window that was
 * never shown cannot provide. They stay in `pnpm e2e`, and are skipped by the quiet runner rather
 * than allowed to pass for the wrong reason.
 */
const WINDOW_SPECS = [
  '**/presence.spec.ts',
  '**/distraction-sensor.spec.ts',
  '**/window-bounds.spec.ts',
];

const quiet = process.env['FOCUSLOOP_E2E_HIDDEN'] === '1';

/**
 * The fast path: one journey per surface, not every assertion about it.
 *
 * Filtering by title rather than tagging the tests keeps the suite itself unchanged — a tag argument
 * on a long `test(...)` call makes Prettier wrap the call and re-indent the whole body, which turns a
 * one-line selection into a thousand-line diff. A title that changes is a title that stops matching,
 * so `e2e:smoke` prints the tests it selected and a shrunken run is visible rather than silent.
 */
const SMOKE_TITLES = [
  'golden path: learn, get interrupted, resume, see the outcome',
  'the app explains itself while nothing is running',
  'the first-run questionnaire asks once and writes real settings',
  'the home page starts a session, browses courses, and takes material in',
  'a step records what the learner wrote, and answers a quiz it asks',
  'sidebar keeps learning navigation; modal General and Models tabs persist preferences',
  'closing the window hides it in companion mode, and the run carries on without it',
];

const smoke = process.env['FOCUSLOOP_E2E_SMOKE'] === '1';
const smokeGrep = new RegExp(
  SMOKE_TITLES.map((title) => title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
);

/**
 * Electron-only suite: no browser binaries are required, because Playwright
 * drives the app's own Chromium through the Electron binary.
 */
export default defineConfig({
  testDir: './tests',
  testIgnore: quiet ? WINDOW_SPECS : [],
  grep: smoke ? smokeGrep : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env['CI'] === 'true' ? 1 : 0,
  reporter: process.env['CI'] === 'true' ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    trace: 'retain-on-failure',
    // The CI workflow uploads `test-results/` when the suite fails. The trace is the better artefact
    // for a DOM problem; the screenshot is the one a reviewer can look at without a viewer.
    screenshot: 'only-on-failure',
  },
});
