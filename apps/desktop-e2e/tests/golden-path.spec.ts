import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_RESUME_POLICY_CONFIG } from '@focusloop/shared-types';
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { hermeticEnv } from '../hermetic-env.mjs';
import { fireDemoEvent } from '../demo-events.mjs';
import { openMoreData } from '../support/record-screen';
import { openSidebar } from '../support/sidebar';

const DESKTOP_MAIN = resolve(__dirname, '..', '..', 'desktop', 'dist', 'main', 'main.cjs');

let app: ElectronApplication;
let window: Page;
let userDataDir: string;

/**
 * Starts the packaged main process against a given profile directory.
 *
 * Called more than once because "the choice survives a restart" can only be
 * shown by actually restarting. The renderer is served over `file://`, where
 * `page.reload()` fails outright, so a relaunch is also the only option.
 */
async function launch(): Promise<{ app: ElectronApplication; window: Page }> {
  /*
   * A launch against a held lock fails *here*, not at `firstWindow()`. Measured on 2026-09-28 against a
   * profile whose lock was held by a live instance: `electron.launch` rejected after 3.0s with
   * "Target page, context or browser has been closed - [pid=…] <process did exit: exitCode=0,
   * signal=null>". That names a closed page, which sends the reader into the renderer, where nothing is
   * wrong — and the issue that filed this had reconstructed the failure as a hang on `firstWindow()`.
   *
   * `main.ts` quits a second instance on the single-instance lock, and it does so cleanly
   * (`app.quit()`); an app that crashed would not exit 0. So a clean exit is the tell, and anything
   * else keeps Playwright's own words with the place to look attached (#44).
   */
  const launched = await electron
    .launch({
      args: [DESKTOP_MAIN, `--user-data-dir=${userDataDir}`],
      env: hermeticEnv(),
    })
    .catch((cause: unknown) => {
      const detail = String(cause);
      throw new Error(
        detail.includes('exitCode=0')
          ? `the app exited cleanly instead of starting: another instance still holds the single-instance lock for ${userDataDir} (#44): ${detail}`
          : `the app failed to start; a leftover process holding the single-instance lock for ${userDataDir} is the usual cause (#44): ${detail}`,
      );
    });

  /*
   * A launch that resolves and then dies before a window appears. This is *not* the lock path — that one
   * fails inside `electron.launch()` above — and it is not the common path either: measured on
   * 2026-09-28, `windows()` is already 1 at the moment launch resolves, on all three launches of a
   * restarting test, so this catch stays dormant in a healthy run. It exists for the failure `main.ts`
   * records against its own bootstrap — `app.exit(1)` after `whenReady()`, which happened once on
   * EADDRINUSE — where the app is connected, then gone, with no window: the one case left where the error
   * names a closed page rather than saying what happened.
   */
  const firstWindow = await launched.firstWindow().catch((cause: unknown) => {
    throw new Error(
      `the app started but showed no window — it may have failed to bootstrap, so see the main-process output (#44): ${String(
        cause,
      )}`,
    );
  });

  await firstWindow.waitForLoadState('domcontentloaded');
  return { app: launched, window: firstWindow };
}

/** How long a closed app is given to actually leave before the next launch is refused. */
const PROCESS_EXIT_TIMEOUT_MS = 15_000;

/**
 * Closes the app and waits for its process to be gone, not merely asked to go.
 *
 * `app.close()` already carries a process-exit wait — it quits the app and then awaits the spawned child's
 * `close` event — so this is a post-condition rather than a repair. It cannot fire on a machine where that
 * wait works, and the suite passes identically without it. What it buys is the two things the event does
 * not: a *named* failure if the process is somehow still there afterwards (Playwright spawns through a
 * shell, which is the one place the wrapper's exit and Electron's can come apart), and a teardown that
 * cannot leave the lock behind for the next run.
 *
 * It is not the regression test for #44 and does not pretend to be: the launch that dies on the lock is
 * the part that reproduces, and that message is fixed in `launch()` where the failure lands.
 */
async function closeAndWait(application: ElectronApplication): Promise<void> {
  const child = application.process();
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once('exit', () => resolve());
  });

  const started = Date.now();
  await application.close();

  let timer: NodeJS.Timeout | undefined;
  const stillAlive = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), PROCESS_EXIT_TIMEOUT_MS);
  });
  const left = await Promise.race([exited.then(() => false), stillAlive]);
  clearTimeout(timer);

  if (left) {
    throw new Error(
      /*
       * The number is elapsed since `close()` was *called*, not since it returned: the message has to be
       * true, and `close()` carries Electron's whole shutdown, which has no timeout of its own.
       *
       * The pid is described rather than called "the Electron process": Playwright spawns through
       * `shell: true` on Windows only, so there this pid is the wrapper's — cmd.exe, not electron.exe — and
       * on every other platform it is Electron itself. A reader who pastes it into `tasklist` should not be
       * told the wrong thing on either.
       */
      `the app did not exit: pid ${String(child.pid)} (${
        process.platform === 'win32'
          ? 'the cmd.exe wrapper Playwright spawns through, not electron.exe'
          : 'this is Electron itself'
      }) was still alive ${
        Date.now() - started
      }ms after close() was called; the next launch would die on the single-instance lock (#44)`,
    );
  }
}

/**
 * Closes the app, waits for it to leave, and starts a new one — the sequence #44 is about, in one place so
 * that a bare `app.close()` cannot creep back into the file.
 *
 * The pid check is documentation, not a guard: after a launch that resolved, the application object is a
 * fresh one over a fresh spawn, so the pids differ by construction and this cannot observe the thing its
 * sentence suggests. What carries the weight is `closeAndWait` and the message in `launch()`. It is kept
 * because it states the intent, with the two ways it can lie written down: OS pid reuse between the close
 * and the next spawn (a false failure), and Windows, where the pid is the cmd.exe wrapper's rather than
 * Electron's — so even "a new app" is not quite what it compares.
 */
async function restartApp(): Promise<void> {
  const previous = app.process().pid;
  await closeAndWait(app);
  ({ app, window } = await launch());
  expect(app.process().pid, 'the relaunch is a new app, not the one that just closed').not.toBe(
    previous,
  );
}

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'focusloop-e2e-'));
  ({ app, window } = await launch());
});

test.afterAll(async () => {
  /*
   * Teardown must not report a second failure when a test has already failed. A locked or
   * half-closed profile directory turns one real defect into two red results, which is how
   * every future failure gets harder to read (#107).
   */
  try {
    /*
     * Waited on rather than fired and forgotten: a process left holding the single-instance lock
     * outlives this run and breaks the *next* one with a message about a closed page, which is the trap
     * #44 describes. Printed rather than thrown, because teardown must not add a second red result
     * (#107) — but not silent either, since a run that ends green with electron processes still alive is
     * the artifact #44 recorded.
     */
    if (app !== undefined) await closeAndWait(app);
  } catch (error) {
    console.error(`e2e teardown did not see the app exit: ${String(error)}`);
  }

  // Its own try, so that failing to close cannot also skip the cleanup: the two risks are independent.
  if (userDataDir !== undefined) {
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Leftover temp dir beats a second failure that hides the first.
    }
  }
});

/** The state chip's visible text is translated; the raw state is a data attribute. */
function stateIs(expected: string) {
  return expect(window.getByTestId('state')).toHaveAttribute('data-state', expected);
}

/**
 * A path as the filesystem sees it, or as given when it cannot be resolved.
 *
 * Two spellings can name one directory — a symlinked prefix on macOS, a differently cased drive on Windows —
 * and a comparison that treats those as a mismatch is testing how the OS spells a path rather than where the
 * app says its data is. A path that does not resolve is returned unchanged, so a path that is wrong still
 * fails with both strings printed.
 */
function resolvedPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : path;
}

/**
 * The recall gesture, as a person performs it: hovering the floating button peeks the
 * sidebar out, and the press that pins it lands on the peeked panel. The button itself
 * stays under the pointer — it is the anchor the peek hangs off, and hiding it would hand
 * the hover to a different element mid-gesture — but the panel is the target the hover was
 * asking for, and the bigger one to press.
 */
async function pinThroughPeek(): Promise<void> {
  const fab = window.getByTestId('sidebar-expand');
  const sidebar = window.locator('.sidebar');
  await fab.hover();
  await expect(sidebar).toBeVisible();
  /*
   * Pressed at the brand, not at the panel's centre. The whole sidebar is the pin target
   * (`pinIfPeeking`), and its centre is not inert: the column is laid out differently while it
   * peeks, so for a frame or two the point that the centre lands on is the language row — and a
   * press there changes the interface language instead of pinning anything, which leaves every
   * later English role query looking for a link that is now called 首页. The brand block is the
   * same inert text in both layouts, so the press means one thing either way.
   */
  await sidebar.click({ position: { x: 116, y: 30 } });
  await expect(fab).toBeHidden();
  await expect(sidebar).toBeVisible();

  /*
   * Pinning animates the column back to its 232px (`grid-template-columns`, 180ms), and a
   * control inside a moving column is not where Playwright measured it: "visible" is true
   * from the first frame, so a press aimed at the toggle can land where the toggle was
   * mid-flight — the leading edge of the panel, which is where the folded rail's recall
   * tile then appears. The hover that lands on it peeks the panel straight back out, and
   * the fold the test just asked for looks like it did nothing. Wait for the panel to
   * arrive, so the gesture is over when the test says it is.
   */
  await expect
    .poll(() => sidebar.evaluate((el) => Math.round(el.getBoundingClientRect().width)))
    .toBe(232);
}

/**
 * Clicks a sidebar link, recalling the folded sidebar first.
 *
 * While a task is live the shell hides the sidebar — no icon rail — and the floating button
 * in the top-left corner is the only way back, which is exactly how a learner reaches the
 * navigation mid-focus, so tests that need a link go through the recall.
 *
 * The two steps are retried as a pair rather than assumed. Both the fold and the recall are
 * driven by things that move on their own: a commitment that becomes current folds the
 * sidebar even while a test is looking at it (which is what closing the resume card with
 * Escape invites a moment later), and a recall only holds until the next navigation away
 * from the focus screen returns to the folded default. "The navigation is reachable" is
 * the property under test, and reaching for it again is what a learner would do.
 */
async function clickSidebarLink(name: string): Promise<void> {
  const sidebar = window.locator('.sidebar');
  await expect(async () => {
    /*
     * Folded either way — the learner's collapse or the focus phase — the sidebar is
     * `visibility: hidden`, and that takes its links out of the accessibility tree: a role
     * query cannot even find them, let alone click them, so the recall has to come first.
     * A peek, by contrast, is merely out of the grid, and pinning it is harmless.
     */
    const folded = await sidebar.evaluate((el) => {
      const style = getComputedStyle(el);
      return style.visibility === 'hidden' || style.position === 'fixed';
    });
    if (folded) await pinThroughPeek();
    await sidebar.getByRole('link', { name }).click({ timeout: 2_000 });
    const target =
      name === 'Home' || name === '首页'
        ? 'nav-home'
        : name === 'Dashboard' || name === '数据面板'
          ? 'nav-dashboard'
          : 'nav-focus';
    await expect(window.getByTestId(target)).toHaveAttribute('aria-current', 'page');
    // Focus transitions return to the folded default; non-focus assertions may recall the summary.
    if (target !== 'nav-focus') await openSidebar(window);
  }).toPass({ timeout: 20_000 });
}

/**
 * The content column's box, rounded. A peek must leave it untouched, so the assertion is
 * an equality on the whole box rather than on one edge: a column that kept its `left` and
 * lost its width is still a broken screen.
 */
async function contentBox(): Promise<{ left: number; width: number }> {
  return window.locator('.content').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { left: Math.round(rect.left), width: Math.round(rect.width) };
  });
}

/**
 * The focus screen's columns, measured from the page: where the workspace starts and how wide it is,
 * the content's own padding, the width left for it to centre in, and the two boxes that decide whether
 * it has room — the floating recall button and the sidebar panel itself.
 *
 * `clientWidth` rather than the bounding box for the content: a bounding box includes the scrollbar,
 * which lives inside the padding box, and half of that 15px would land in the centring term the
 * assertions below compute.
 */
async function focusColumns(): Promise<{
  readonly workspaceLeft: number | null;
  readonly workspaceWidth: number | null;
  readonly clockLeft: number | null;
  readonly paddingLeft: number;
  readonly inner: number;
  readonly fabRight: number;
  readonly panelRight: number;
  readonly windowWidth: number;
}> {
  return window.locator('.content').evaluate((el) => {
    const style = getComputedStyle(el);
    const paddingLeft = Number.parseFloat(style.paddingLeft);
    const paddingRight = Number.parseFloat(style.paddingRight);
    const box = (selector: string): DOMRect | null =>
      document.querySelector(selector)?.getBoundingClientRect() ?? null;
    const workspace = box('.focus-workspace');
    const fab = box('.sidebar-fab');
    return {
      workspaceLeft: workspace ? workspace.left : null,
      workspaceWidth: workspace ? workspace.width : null,
      clockLeft: box('.focus-clock')?.left ?? null,
      paddingLeft,
      inner: el.clientWidth - paddingLeft - paddingRight,
      // A `display: none` button measures as a zero box at the origin, which is not "clear of it".
      fabRight: fab && fab.width > 0 ? fab.right : 0,
      panelRight: box('.sidebar')?.right ?? 0,
      // `globalThis`, not `window`: inside this callback `window` is the Playwright page object.
      windowWidth: globalThis.innerWidth,
    };
  });
}

/*
 * The plan is closed until a press opens it, and the toggle is a toggle: pressing it while the
 * panel is open closes the very thing the caller is about to look at. Every entry point that needs
 * the plan goes through this, so "is it already open" is asked in one place.
 */
async function openPlan(): Promise<void> {
  const toggle = window.getByTestId('focus-plan-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(window.locator('.plan')).toBeVisible();
}

/** The plan's rows, by title, in the order they are rendered. */
async function planTitles(): Promise<string[]> {
  return window.locator('[data-testid=plan-block] .plan__title').allInnerTexts();
}

/**
 * Drags a row by its grip onto the slot another row occupies (#23).
 *
 * The pointer path as a person performs it: press the grip, move, release. Two details are
 * load-bearing rather than decoration. The move is issued in steps, because the drop target is read
 * from the pointer's position and a single jump is one sample; and the drop marker is asserted
 * *before* the release, because a release that commits an order the learner was never shown is the
 * defect the marker exists to prevent.
 */
async function dragPlanRow(fromRow: number, toRow: number): Promise<void> {
  const grip = window.getByTestId('plan-grip').nth(fromRow);
  const target = window.locator('[data-testid=plan-block]').nth(toRow);

  /*
   * `hover` rather than a box measured up front. It waits for the row to hold still and brings it into
   * view, and pressing the grip focuses it - which can scroll the sheet a moment after the press. A box
   * read before that aims the pointer at where the row used to be, which lands the drag on a neighbour.
   */
  await grip.hover();
  await window.mouse.down();

  const targetBox = await target.boundingBox();
  if (targetBox === null) throw new Error('the plan has no rows to drag');

  // Four pixels into the target row: inside it, and clear of the seam with the row above.
  await window.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 4, { steps: 4 });
  await expect(target).toHaveAttribute('data-drop', '');
  await window.mouse.up();
}

/** The keyboard path: put the keyboard on a row's grip and press a key (or an `A+B` combination). */
async function pressOnGrip(fromRow: number, key: string, times = 1): Promise<void> {
  await window.getByTestId('plan-grip').nth(fromRow).focus();
  for (let press = 0; press < times; press += 1) await window.keyboard.press(key);
}

/*
 * First on purpose: everything below claims to exercise the offline path, and that claim is only
 * true when no provider credential reached the child process. The model entry is the product's own
 * answer to "which model is speaking" — without `hermeticEnv()` clearing the key, a developer machine
 * that exports `FOCUSLOOP_DEEPSEEK_API_KEY` would show a connected model and this test would fail
 * rather than silently spend their key.
 *
 * The model's name used to be read from the footer's meta line, which now carries only the run mode
 * and the version: the name moved to the entry that changes it, and it stays visible there rather
 * than behind the disclosure, so this assertion keeps its teeth.
 */
test('the suite exercises the offline mock, never a real provider', async () => {
  await pinThroughPeek();
  const entry = window.getByTestId('model-entry');
  await expect(entry).toBeVisible();
  // The model name is locale-independent; the mode label is the English default of a fresh profile.
  await expect(entry).toContainText('focusloop-mock-v1');
  await expect(entry.locator('.model-entry__state')).toHaveAttribute('data-state', 'offline');
  await expect(window.locator('.footer__meta')).toContainText('offline mode');
});

/*
 * Second on purpose: the app boots with nothing running, which is the only state this block appears in.
 * Waiting until later in the file would mean ending a session to get back to it, and the golden path
 * below starts one.
 */
test('the app explains itself while nothing is running', async () => {
  const gettingStarted = window.getByTestId('getting-started');
  await expect(gettingStarted).toBeVisible();
  await gettingStarted.locator('summary').click();

  /*
   * The path, in the order it happens. It is asserted as a list *of* items, not just as text: `li` keeps
   * its `listitem` role inside anything, so counting items alone would still pass if the container had
   * been changed to a `div` - which is what the `list` assertion below is for. (It pins the element,
   * which is the markup the markers come from; it does not claim anything about a browser's own
   * accessibility tree, which no test here can see.)
   */
  await expect(gettingStarted.getByRole('list')).toHaveCount(1);
  await expect(gettingStarted.getByRole('listitem')).toHaveCount(3);

  const steps = gettingStarted.getByRole('listitem');
  await expect(steps.first()).toContainText('Pick a course');
  await expect(steps.last()).toContainText('focus screen');
  await expect(steps.last()).toContainText('small step');

  /*
   * And the second step names the control it sends the learner to. This is the assertion that would have
   * caught the first version of this copy, which said "start one micro task from the plan" - the plan is
   * a panel that starts closed and is not on the path at all, so a learner following the block in order
   * would have arrived on the focus screen and found nothing called the plan. Reading the label off the
   * button rather than writing it here is what keeps this step's wording and that control together - and
   * it is this step only: the other two are prose, and no assertion ties them to a label.
   */
  const startLabel = await window.getByTestId('start-session').first().innerText();
  await expect(steps.nth(1)).toContainText(startLabel);

  // And it ends on the product's premise rather than on the learner's homework.
  await expect(gettingStarted).toContainText('Stop whenever you like');
  await expect(gettingStarted).toContainText('Coming back later is the point');

  // The status line it sits above is still there and still says the other thing: one line reports what
  // is happening, the other says what to do about it.
  await expect(gettingStarted).toContainText('No session running');

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('golden path: learn, get interrupted, resume, see the outcome', async () => {
  // 1. The app boots into Home with the built-in demo course.
  await expect(
    window.getByRole('heading', { name: 'Keep your learning continuous' }),
  ).toBeVisible();
  const courseCard = window.getByTestId('course-card').first();
  await expect(courseCard).toContainText('Red-black trees');

  // 2. Start a session from the demo course.
  await courseCard.getByTestId('start-session').click();
  await stateIs('READY');

  // 3. Begin the first micro task.
  await window.getByTestId('start-task').first().click();
  await stateIs('FOCUSED');
  const firstTaskTitle = await window.getByTestId('task-title').innerText();

  // 4. Complete it.
  await window.getByTestId('complete-task').click();
  await expect(window.getByTestId('tasks-completed')).toBeVisible();

  // 5. Simulate a distraction.
  await fireDemoEvent(window, 'distraction');
  await stateIs('DISTRACTED');
  await expect(window.getByTestId('flight-message')).toHaveText('Your place is saved.');

  // 6. ...and a late return: the state engine must mark the interruption.
  await fireDemoEvent(window, 'return');
  await stateIs('INTERRUPTED');
  await expect(window.getByTestId('flight-message')).toHaveText('Welcome back. Pick up here.');

  // 7. The resume card appears and restores the cognitive position.
  const resume = window.getByRole('region', { name: 'Resume where you left off', exact: true });
  await expect(resume).toBeVisible();
  await expect(resume).toContainText('Continue');
  await expect(resume).toContainText('Next step:');

  // No IPC call may have failed while the card came up.
  await expect(window.locator('.banner--error')).toHaveCount(0);

  // 8. Continue.
  await window.getByTestId('resume-continue').click();
  await expect(resume).toBeHidden();
  await stateIs('RESUMING');

  // 9. The dashboard reflects the interruption and a measured resume latency.
  await clickSidebarLink('Dashboard');
  await expect(window.getByTestId('interruptions')).toHaveText('1');
  await expect(window.getByTestId('tasks')).toContainText('/ 5');
  await expect(window.getByTestId('latency')).not.toHaveText('—');
  await expect(window.getByTestId('duration')).toBeVisible();

  // The task the learner was on is still the task they resume into.
  await clickSidebarLink('Focus Session');
  expect(firstTaskTitle.length).toBeGreaterThan(0);

  // Every screen the learner visited was rendered without an IPC failure.
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the remaining work is shown as a plan of equal rows', async () => {
  await clickSidebarLink('Focus Session');
  await window.getByTestId('focus-plan-toggle').click();
  await expect(window.locator('.plan')).toBeVisible();

  // One block per remaining micro task. The demo course has five; the golden path finished one.
  const blocks = window.locator('[data-testid=plan-block]');
  await expect(blocks).toHaveCount(4);

  const boxes = await blocks.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return { top: box.top, height: box.height };
    }),
  );

  /*
   * No row is taller than another, however differently the tasks are estimated: a length is a poor place
   * to read a number from, so the estimate is written on the row instead - asserted below, because the
   * even column only makes sense while the number is still there.
   */
  const heights = boxes.map((box) => box.height);
  expect(Math.max(...heights)).toBe(Math.min(...heights));

  // And the rows tile the column, so the plan reads as one continuous list.
  for (let index = 1; index < boxes.length; index += 1) {
    const previous = boxes[index - 1]!;
    const current = boxes[index]!;
    expect(Math.abs(previous.top + previous.height - current.top)).toBeLessThan(1);
  }

  // Every row carries its estimate, and the legend says that is what the number is.
  await expect(blocks.locator('.plan__estimate')).toHaveCount(4);
  await expect(window.getByTestId('plan-legend')).toContainText('estimate');

  // The total is stated, so it does not have to be added up from the blocks.
  await expect(window.getByTestId('plan-remaining')).toContainText('left');

  // Every block is still startable, which is the whole point of showing it.
  await expect(window.locator('.plan').getByTestId('start-task')).toHaveCount(4);

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the app keeps working when the agent has nothing to say', async () => {
  await clickSidebarLink('Home');
  await expect(
    window.getByRole('heading', { name: 'Keep your learning continuous' }),
  ).toBeVisible();

  /*
   * A session is running, so the getting-started block is gone - with nothing dismissed and nothing
   * stored, which is what makes it contextual rather than a nag (#21). The course cards are asserted in
   * the same breath so that "not there" cannot be "the page is somewhere else".
   */
  await expect(window.getByTestId('course-card').first()).toBeVisible();
  await expect(window.getByTestId('getting-started')).toHaveCount(0);

  // Overload: the policy must offer a break, and the learner can decline it.
  await clickSidebarLink('Focus Session');
  await fireDemoEvent(window, 'overload');
  const agent = window.locator('.agent');
  await expect(agent).toBeVisible();
  await expect(agent).toHaveAttribute('data-action', 'BREAK');
  await agent.getByRole('button', { name: 'Not now' }).click();
  await expect(agent).toBeHidden();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('resume is offered once, by the resume card alone', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  await fireDemoEvent(window, 'distraction');
  await fireDemoEvent(window, 'return');

  // The card is the surface for RESUME; the agent panel must not repeat it.
  await expect(
    window.getByRole('region', { name: 'Resume where you left off', exact: true }),
  ).toBeVisible();
  await expect(window.locator('.agent')).toBeHidden();

  await window.getByTestId('resume-continue').click();
  await expect(
    window.getByRole('region', { name: 'Resume where you left off', exact: true }),
  ).toBeHidden();
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the dashboard re-aggregates when the window changes', async () => {
  // The previous test left a commitment running, so the sidebar starts folded away.
  await clickSidebarLink('Dashboard');
  await expect(window.getByTestId('insights-total')).toBeVisible();

  // The 7-day window always renders exactly one cell per calendar day.
  await window.getByTestId('range-week').click();
  await expect(window.locator('.heat__day')).toHaveCount(7);

  // Today, and "this session", are both a single day.
  await window.getByTestId('range-today').click();
  await expect(window.locator('.heat__day')).toHaveCount(1);
  await window.getByTestId('range-session').click();
  await expect(window.locator('.heat__day')).toHaveCount(1);

  // The window was not empty: the donut drew something and the ring has a centre.
  await window.getByTestId('range-all').click();
  await expect(window.locator('.donut svg circle').first()).toBeVisible();
  await expect(window.getByTestId('focus-ratio')).toContainText('%');

  // The footnote belongs below the row it annotates, and the ring and its legend belong on that same
  // row. Both are layout facts, so they are measured rather than read off the template — the revision
  // of this note that was written into the template instead of measured is the one that pushed the
  // legend off the ring's row and took a whole review round to notice.
  const ring = await window.locator('.donut').boundingBox();
  const legend = await window.locator('.legend').boundingBox();
  const rowBox = await window.locator('.donut-row').boundingBox();
  const hint = await window.getByTestId('focus-ratio-hint').boundingBox();
  if (ring === null || legend === null || rowBox === null || hint === null) {
    throw new Error('the ring, its legend, their row and the hint must all be laid out');
  }

  const overlap =
    Math.min(ring.y + ring.height, legend.y + legend.height) - Math.max(ring.y, legend.y);
  /*
   * Side by side when the row is wide enough for both, wrapped when it is not. The wrap is a responsive
   * decision, not the defect: the Windows runner measures a row that cannot hold both and wraps, where
   * `overlap` is -20 there and +132 here. Asserting the overlap unconditionally asserted this machine's
   * window width — the same mistake the tutor test made with `'above'`, caught the same way, by CI. The
   * width is measured, so the expectation follows the layout instead of assuming it; a legend that wraps
   * while the row *does* have room for it is still caught, because then `sideBySide` is true.
   */
  if (rowBox.width >= ring.width + legend.width) {
    expect(overlap, "the legend shares the ring's row instead of sitting under it").toBeGreaterThan(
      Math.min(ring.height, legend.height) / 2,
    );
  }
  expect(hint.y, 'the hint sits below the row').toBeGreaterThanOrEqual(
    rowBox.y + rowBox.height - 1,
  );
  // The row, not the ring: a hint boxed into the ring's column is exactly the ring's width, so comparing
  // against the ring would pass for the one layout this line exists to catch. The hint and the row are
  // both block children of the same panel, so they are equally wide when the hint is a footnote to both.
  expect(hint.width, 'the hint spans the row, not one column of it').toBeGreaterThanOrEqual(
    rowBox.width - 1,
  );

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the sidebar summary refreshes without hijacking the dashboard window', async () => {
  await clickSidebarLink('Dashboard');
  await window.getByTestId('range-week').click();
  await expect(window.getByTestId('range-week')).toHaveAttribute('aria-pressed', 'true');

  // The sidebar is always the "today" window, whatever the dashboard is showing, and
  // it is populated from its own request rather than from the dashboard's summary.
  await expect(window.getByTestId('today-total')).not.toHaveText('—');

  // An event refreshes the ambient summary...
  await fireDemoEvent(window, 'confusion');
  await expect(window.getByTestId('today-meta')).toBeVisible();

  // ...and must not drag the dashboard's window back to "today". One cell per calendar
  // day is the proof: the sidebar asking for "today" would leave exactly one.
  await expect(window.getByTestId('range-week')).toHaveAttribute('aria-pressed', 'true');
  await expect(window.locator('.heat__day')).toHaveCount(7);

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the theme can be switched and the choice survives a restart', async () => {
  // Restarting the app mid-test takes longer than a normal assertion sequence.
  test.setTimeout(90_000);

  await clickSidebarLink('Dashboard');

  await window.getByTestId('nav-settings').click();
  await window.getByTestId('theme-light').click();
  await expect(window.locator('html')).toHaveAttribute('data-theme', 'light');
  await window.getByTestId('theme-dark').click();
  await window.getByTestId('layout-choice').selectOption('classic');
  await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark');
  await window.getByTestId('settings-close').click();

  // The preference, not the resolved theme, is what gets stored.
  await restartApp();
  await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark');

  /*
   * And a second restart in a row. One restart succeeding is what hid this in the first place (#44):
   * the relaunch that arrives while the previous process is still leaving is the one that cannot
   * start, and a single restart never produces that launch.
   */
  await restartApp();
  await expect(window.locator('html')).toHaveAttribute('data-theme', 'dark');

  // `Auto` resolves against the OS rather than pinning a theme.
  await clickSidebarLink('Home');
  await expect(window.getByTestId('flight-message')).toHaveCount(0);
  await window.getByTestId('nav-settings').click();
  await expect(window.getByTestId('layout-choice')).toHaveValue('classic');
  await window.getByTestId('layout-choice').selectOption('flight');
  await expect(window.getByTestId('flight-message')).toHaveCount(1);
  await window.getByTestId('theme-system').click();
  await expect(window.locator('html')).toHaveAttribute('data-theme', /^(light|dark)$/);
  await window.getByTestId('settings-close').click();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the interface can be switched to Chinese, and the choice survives a restart', async () => {
  // Restarting the app mid-test takes longer than a normal assertion sequence.
  test.setTimeout(90_000);

  await clickSidebarLink('Home');
  await expect(
    window.getByRole('heading', { name: 'Keep your learning continuous' }),
  ).toBeVisible();

  // 1. Switch to Chinese.
  await window.getByTestId('nav-settings').click();
  await window.getByTestId('general-language').selectOption('zh');
  await window.getByTestId('settings-close').click();
  await expect(window.getByRole('heading', { name: '今天学什么？' })).toBeVisible();
  await expect(window.getByRole('link', { name: '首页' })).toBeVisible();
  await expect(window.getByRole('link', { name: '专注' })).toBeVisible();

  // The document language follows the interface. `<html lang>` is what a screen reader
  // uses to choose a voice, and Chinese read by an English voice is not usable.
  await expect(window.locator('html')).toHaveAttribute('lang', 'zh');

  // The whole screen must move, not just the navigation.
  await expect(window.getByRole('button', { name: '开始学习' }).first()).toBeVisible();
  await expect(window.getByRole('button', { name: '继续学习' })).toBeVisible();

  // 2. The wording the domain emits is translated too — the learner must never
  //    see an English sentence in the middle of a Chinese screen.
  await clickSidebarLink('专注');
  await fireDemoEvent(window, 'overload');
  const agent = window.locator('.agent');
  await expect(agent).toBeVisible();
  await expect(agent).toContainText('一次塞进来的东西太多了');

  /*
   * 2b. Tutor fallbacks are closed codes, not sentences (#108): the Chinese interface
   * must show the Chinese no-model wording. The entry only appears on a running step,
   * so one has to be under way — start it if it can be started, then assert.
   *
   * The assertion below is deliberately unconditional. Guarding the whole block with
   * `if (await startTask.isVisible())` reads as a check but is skippable: on the path
   * where the button is absent the tutor wording is never verified and the test still
   * passes, which is worse than failing.
   */
  const startTask = window.getByTestId('start-task').first();
  if (await startTask.isVisible().catch(() => false)) {
    await startTask.click();
  }
  await stateIs('FOCUSED');
  await expect(window.getByTestId('tutor-entry')).toBeVisible();
  await window.getByTestId('tutor-entry').click();
  await expect(window.getByTestId('tutor-panel')).toBeVisible();
  await window.getByTestId('tutor-mode-HINT').click();
  await window.getByTestId('tutor-question').fill('为什么颜色会变？');
  await expect(window.getByTestId('tutor-ask')).toBeEnabled();
  await window.getByTestId('tutor-ask').click();
  const tutorResult = window.getByTestId('tutor-result');
  await expect(tutorResult).toBeVisible();
  await expect(tutorResult).toContainText('当前没有连接模型');
  await expect(tutorResult).not.toContainText('No model is connected');
  await window.getByTestId('tutor-close').click();
  await expect(window.getByTestId('tutor-panel')).toBeHidden();

  // 3. A restart keeps the language: the store owns it, not the renderer.
  await restartApp();
  await expect(window.getByRole('heading', { name: '今天学什么？' })).toBeVisible();

  // No IPC call may have failed in either language.
  await expect(window.locator('.banner--error')).toHaveCount(0);

  // 4. And back, so the next run starts from a known state.
  await clickSidebarLink('首页');
  await window.getByTestId('nav-settings').click();
  await window.getByTestId('general-language').selectOption('en');
  await window.getByTestId('settings-close').click();
  await expect(
    window.getByRole('heading', { name: 'Keep your learning continuous' }),
  ).toBeVisible();
  await expect(window.locator('html')).toHaveAttribute('lang', 'en');
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Last on purpose. The "overload" command raises a suggestion, and declining it spends
 * part of the intervention policy's session budget — enough of it that running this
 * earlier left the Chinese test above with nothing to show. Ordering is load-bearing
 * here, so this test runs once nothing else still needs the budget.
 */
test('a run of identical events is folded into one row', async () => {
  // The record screen, which is where the log lives: the dashboard keeps to the numbers.
  await openMoreData(window);

  /*
   * The previous test restarted the app, so this also pins that the log is restored from
   * the store on launch rather than only built up from events seen in this renderer.
   *
   * Against `.timeline li` on purpose: the empty history renders its own row inside the same list, so this
   * is the assertion that would fail if the history were empty. Everything below counts *event* rows, which
   * carry their own test id - the empty-state row would otherwise be counted as one.
   */
  await expect(window.locator('.timeline li').first()).not.toContainText('No events recorded');
  const rows = window.locator('[data-testid="timeline-row"]');

  // Break any run that is still open, so the row arithmetic below does not depend on what
  // the previous test happened to leave behind.
  await fireDemoEvent(window, 'success');
  /*
   * #8: the row's text is the learner's wording; the enum member is the row's `title`, the way the state
   * chip's raw value is a data attribute. `toContainText` never consults attributes, so it cannot see it.
   */
  await expect(rows.first().locator('strong')).toHaveAttribute('title', 'QUIZ_CORRECT');
  /*
   * And the wording beside it, because nothing else asserts it: the unit spec exercises the maps, the
   * monitor only proves the *absence* of raw vocabulary, and the attribute above would still pass if the
   * row rendered the wrong key's words.
   */
  await expect(rows.first()).toContainText('Answer was right');
  const rowsBefore = await rows.count();

  // A single "overload" fires three HELP_REQUESTED events back to back. That is how one
  // click used to add three identical cards to the log.
  await fireDemoEvent(window, 'overload');

  await expect(rows).toHaveCount(rowsBefore + 1);

  const newest = rows.first();
  await expect(newest.locator('strong')).toHaveAttribute('title', 'HELP_REQUESTED');
  await expect(newest).toContainText('You asked for help');
  await expect(newest.locator('.timeline__count')).toHaveText('×3');
  // The shorthand is not the accessible name.
  await expect(newest.locator('.timeline__count')).toHaveAttribute('aria-label', '3 times');

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * #22: the intervention outcomes are rows with a share bar, not a five-column table.
 *
 * Its own test rather than a block inside the folding one, which would report a broken share bar under a
 * test named for the event log. It is placed here because outcomes are session-scoped and the session is
 * ended a few tests further on - starting one here would spend intervention budget this file rations, and
 * after the session ends there is nothing left to show.
 *
 * Nothing is hard-coded about *how many* rows there are: that depends on what those earlier tests
 * resolved. The assertions are the properties the markup promises.
 */
test('the intervention outcomes read as rows with a share and a sample size', async () => {
  await openMoreData(window);

  const outcomes = window.locator('[data-testid="outcome-row"]');
  /*
   * Named rather than counted, because this is the one failure here that is not about the markup: with no
   * outcomes resolved by the earlier tests there is nothing to walk, and `not.toHaveCount(0)` would say
   * that in the least useful way possible.
   */
  await expect(
    outcomes,
    'no outcome rows: this test reads the interventions the earlier tests in this file resolved, so run the file rather than this test alone',
  ).not.toHaveCount(0);

  /*
   * Walked rather than sampled: a row whose bar was missing its value would pass every assertion here if
   * only the first row were checked, and "the first row happens to be fine" is not the claim.
   */
  for (const outcome of await outcomes.all()) {
    await expect(outcome.locator('[data-testid="outcome-share"]')).toContainText('%');
    await expect(outcome.locator('[data-testid="outcome-counts"]')).toContainText('N = ');

    const bar = outcome.getByRole('progressbar');
    await expect(bar).toHaveAttribute('aria-valuemin', '0');
    await expect(bar).toHaveAttribute('aria-valuemax', '100');
    await expect(bar).toHaveAttribute('aria-valuenow', /^\d+$/);

    /*
     * The bar, its accessible value and the visible percentage are all one number. Reading the attribute
     * as a number rather than matching text is what makes the comparison meaningful - and `Number(null)`
     * being `0` is why the attribute's presence is asserted above rather than assumed.
     *
     * The width is read twice on purpose: `toHaveAttribute` proves the binding wrote a style attribute at
     * all (a missing one and a `0%` both used to satisfy the arithmetic, and neither is a width), and
     * `style.width` reads that same inline value back to tie it to `aria-valuenow` exactly. The second
     * read is what the first one gave up when it stopped matching the digits.
     */
    const shown = Number(await bar.getAttribute('aria-valuenow'));
    await expect(bar.locator('.bar__fill')).toHaveAttribute('style', /width: \d+%/);
    const width = await bar.locator('.bar__fill').evaluate((fill) => fill.style.width);
    expect(width).toBe(`${shown}%`);
    await expect(outcome.locator('[data-testid="outcome-share"]')).toHaveText(`${shown}% accepted`);
    // The sample size reaches the accessible value too, not only the sighted reader - and so does the
    // share, which `aria-valuetext` would otherwise replace in the announcement.
    await expect(bar).toHaveAttribute('aria-valuetext', /%/);
    await expect(bar).toHaveAttribute('aria-valuetext', /N = \d+/);
  }

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('the non-modal resume notice is keyboard reachable and folds without dismissing', async () => {
  await clickSidebarLink('Focus Session');
  await fireDemoEvent(window, 'distraction');
  await fireDemoEvent(window, 'return');

  const resume = window.getByRole('region', { name: 'Resume where you left off', exact: true });
  await expect(resume).toBeVisible();
  await expect(window.getByRole('dialog')).toHaveCount(0);

  const toggle = window.getByTestId('focus-notice-toggle');
  await toggle.focus();
  await window.keyboard.press('Tab');
  /*
   * The card's first control, which is the check-in's box now that the notice has one. What this pins is
   * unchanged: Tab from the notice's own toggle reaches the card rather than the page behind it.
   */
  await expect(window.getByTestId('recall-input')).toBeFocused();
  await window.keyboard.press('Escape');
  await expect(resume).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  // Reopening still presents the same unresolved choice, rather than recording a dismissal.
  await window.keyboard.press('Enter');
  await expect(resume).toBeVisible();
  await window.getByTestId('resume-continue').click();
  await expect(resume).toBeHidden();
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * #23, and placed here for the same reason the outcomes test is: it needs the remaining tasks the
 * earlier tests in this shared instance left behind, and everything after the session-ending test
 * below has none at all.
 *
 * It restores the order before it finishes. Nothing after it depends on the order, but a test that
 * leaves the app in a state it did not find it in is a test whose next failure has two possible
 * causes, and the one that is not in the failing test is the expensive one.
 */
test('the remaining tasks can be reordered by pointer and by keyboard, and the order survives a restart', async () => {
  // A restart mid-test takes longer than an ordinary assertion sequence.
  test.setTimeout(90_000);

  await clickSidebarLink('Focus Session');
  await openPlan();

  const original = await planTitles();
  expect(
    original.length,
    'the drag and the restart below need three rows to move between, so run the whole file rather than this test alone',
  ).toBeGreaterThan(2);

  const moved = original[0]!;

  /*
   * What the learner is doing, before anything is moved. Reordering is how they decide what comes
   * *next*; if it also started or switched a task, asking for an order would be a way to change step
   * by accident. The pair is recorded rather than asserted once, because the claim is that these two
   * are what the moves below did not touch.
   */
  const taskBefore = await window.getByTestId('task-title').innerText();
  const stateBefore = await window.getByTestId('state').getAttribute('data-state');

  // 1. The pointer: the first row is dragged onto the third row's slot.
  await dragPlanRow(0, 2);
  await expect.poll(planTitles).toEqual([original[1], original[2], moved, ...original.slice(3)]);

  // The step is still the step, and the learner is still in it.
  await expect(window.getByTestId('task-title')).toHaveText(taskBefore);
  await expect(window.getByTestId('state')).toHaveAttribute('data-state', stateBefore ?? '');
  // And the session is still running: moving a row is not a way to leave what they are in the middle of.
  await expect(window.getByTestId('end-session')).toBeVisible();

  // 2. The keyboard: the same row, one place up, from its own grip.
  await pressOnGrip(2, 'ArrowUp');
  await expect.poll(planTitles).toEqual([original[1], moved, original[2], ...original.slice(3)]);

  // Still the same step, still the same session, still running.
  await expect(window.getByTestId('task-title')).toHaveText(taskBefore);
  await expect(window.getByTestId('state')).toHaveAttribute('data-state', stateBefore ?? '');
  await expect(window.getByTestId('end-session')).toBeVisible();
  // And the move is said out loud, because nothing else on the screen reports it.
  await expect(window.getByTestId('reorder-status')).toContainText(moved);
  await expect(window.getByTestId('reorder-status')).toContainText('position 2');
  // The keyboard is left on the row it just moved, not on whatever the re-render put in that slot.
  await expect(window.getByTestId('plan-grip').nth(1)).toBeFocused();

  /*
   * 3. The activation a button advertises, which is the only path for an interface that is Tab and
   *    press. Both directions are asserted, because one of them alone would leave the other as the
   *    direction such a learner cannot reach at all - and this leaves the order where step 2 left it.
   */
  await pressOnGrip(1, 'Enter');
  await expect.poll(planTitles).toEqual([original[1], original[2], moved, ...original.slice(3)]);
  await pressOnGrip(2, 'Shift+Enter');
  await expect.poll(planTitles).toEqual([original[1], moved, original[2], ...original.slice(3)]);
  await expect(window.getByTestId('plan-grip').nth(1)).toBeFocused();

  // 4. A restart keeps it. The order belongs to the session, and the session is a row in a database
  //    rather than anything the renderer is holding.
  const afterMoves = await planTitles();
  await restartApp();
  await clickSidebarLink('Focus Session');
  await openPlan();
  await expect.poll(planTitles).toEqual(afterMoves);

  // 5. Back to the order it started in, so the run continues from the state it found.
  await pressOnGrip(1, 'ArrowUp');
  await expect.poll(planTitles).toEqual(original);

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Also last: it ends the only running session, so anything after it would have nothing to
 * work with.
 */
test('ending a session leaves nothing current', async () => {
  // The previous test left a commitment running, so the sidebar starts folded away.
  await clickSidebarLink('Focus Session');
  await expect(window.getByTestId('end-session')).toBeVisible();

  await window.getByTestId('end-session').click();

  /*
   * This assertion is only reachable now that starting a session ends the running one.
   * Before that, an older session was still active underneath, so the app silently handed
   * itself back to it and "no session running" never appeared.
   */
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();

  await clickSidebarLink('Home');
  await expect(window.getByText('No session running. Pick a course below to begin.')).toBeVisible();
  // And it comes back on its own, which is the other half of "contextual rather than remembered".
  await expect(window.getByTestId('getting-started')).toBeVisible();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Last: it runs its own session from start to finish, so the "nothing to work with" left
 * by the test above is a state it brings itself out of. It fires no demo event, so the
 * intervention budget the folding test above relies on is not disturbed.
 */
test('the sidebar folds on click, and focus folds it fully, with a floating recall', async () => {
  // 1. A running commitment folds the whole sidebar away — no icon rail. The floating
  //    button is the only control left, so the fold cannot strand the navigation.
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();
  await stateIs('FOCUSED');
  await expect(window.locator('.sidebar')).toBeHidden();
  await expect(window.getByTestId('sidebar-expand')).toBeVisible();

  // Hidden is not the same as gone: the fold only pays off if the sidebar's column
  // actually closes and the content takes the space.
  const contentLeft = await window
    .locator('.content')
    .evaluate((el) => el.getBoundingClientRect().left);
  expect(contentLeft).toBeLessThan(2);

  /*
   * And the focus screen is the place the fold has to pay off, not the one place it does not: the
   * workspace takes the window. It used to keep the open sidebar's whole column — 232px plus the base
   * padding — so the peeked panel below could only ever slide over an empty gutter, at the price of a
   * 256px band of nothing down the left of the one screen the learner is meant to be looking at.
   *
   * What is left is the floating recall button's own column plus the centring the content measure adds,
   * and nothing else — asserted as an equality rather than a maximum, because "there is no reservation
   * left" is the claim and any reserved column is exactly the failure. The button's clearance is checked
   * separately: a stage shoved back under it is a different regression with the same cause.
   */
  const fold = await focusColumns();
  expect(fold.workspaceLeft).not.toBeNull();
  const workspaceLeft = fold.workspaceLeft ?? 0;
  const workspaceWidth = fold.workspaceWidth ?? 0;
  const centred = (fold.inner - workspaceWidth) / 2;
  expect(Math.abs(workspaceLeft - fold.paddingLeft - centred)).toBeLessThan(1);
  expect(fold.fabRight).toBeGreaterThan(0);
  expect(workspaceLeft).toBeGreaterThan(fold.fabRight);
  // The space it took back is the sidebar's, so the width has to be the window's, less two paddings.
  expect(workspaceWidth).toBeGreaterThan(fold.windowWidth - 260);

  // 1b. Finishing the step is a shell-narrowing phase too — `keepsRail` in
  //     `core/focus-phase.ts`, which the canvas publishes as `data-rail` — so the fold must
  //     not hand the chrome back at the moment the next action is the only useful thing on
  //     screen. The rail used to come back here, and so would a fold keyed on the phase names
  //     by hand; this assertion is what keeps the two policies on one switch.
  await window.getByTestId('complete-task').click();
  await expect(window.locator('.sidebar')).toBeHidden();
  await expect(window.getByTestId('sidebar-expand')).toBeVisible();
  // The following step is offered in the confirmation itself, not in the (closed) plan.
  await window.locator('.focus-task--complete').getByTestId('start-task').click();
  await stateIs('FOCUSED');
  await expect(window.locator('.sidebar')).toBeHidden();

  // 2. Hovering the button peeks the sidebar out as an overlay — visible, but the
  //    content column must not move: a peek is a look, not a reflow.
  const contentBeforePeek = await contentBox();
  await window.getByTestId('sidebar-expand').hover();
  await expect(window.locator('.sidebar')).toBeVisible();

  //    Not "the left edge is still where it was" but "the box is the same box": the
  //    peeked sidebar leaves the grid, and a content column placed by document order
  //    would be handed the folded 0px track instead of its own — the page squeezed into
  //    the padding it still carried, which is how a peek came out as a broken layout or
  //    a screen with nothing on it at all.
  expect(await contentBox()).toEqual(contentBeforePeek);

  //    The peek is a cover, not a swap: the panel is the docked sidebar's own opaque surface,
  //    lifted off the page with a shadow, so what it slides over is covered rather than
  //    half-visible through it. Chromium may serialize the colour as rgb(), rgba() or
  //    color(srgb ... / a), so the alpha is read from the shape of the value.
  const panel = await window.locator('.sidebar').evaluate((el) => {
    const style = getComputedStyle(el);
    const color = style.backgroundColor;
    const alphaOf = (value: string): number => {
      const srgb = value.match(/\/\s*([\d.]+)\s*\)$/);
      if (srgb) return Number(srgb[1]);
      const components = (value.match(/rgba?\(([^)]+)\)/)?.[1] ?? '').split(/[,/]\s*/);
      return components.length === 4 ? Number(components[3]) : 1;
    };
    return {
      backgroundAlpha: alphaOf(color),
      backdropFilter: style.backdropFilter,
      boxShadow: style.boxShadow,
    };
  });
  expect(panel.backgroundAlpha).toBe(1);
  expect(panel.backdropFilter).toBe('none');
  expect(panel.boxShadow).not.toBe('none');

  /*
   *    And the workspace itself stays where the fold left it. That is the half of "a peek is a look,
   *    not a reflow" that can still break now: the reservation the panel used to be handed is gone, so a
   *    peek that changed the content's padding — or a grid that handed the content the folded track —
   *    would move the stage out from under the pointer that opened the panel. The panel covers the
   *    stage's left edge on a window this narrow, which is what a drawer over a page does; the countdown
   *    is in the stage's right-hand column and must never be under it.
   */
  const duringPeek = await focusColumns();
  expect(duringPeek.workspaceLeft).toBe(workspaceLeft);
  expect(duringPeek.clockLeft).not.toBeNull();
  expect(duringPeek.clockLeft ?? 0).toBeGreaterThanOrEqual(duringPeek.panelRight);

  // 3. Moving the pointer away folds it straight back.
  await window.mouse.move(640, 400);
  await expect(window.locator('.sidebar')).toBeHidden();

  // 4. A click, by contrast, pins it open for as long as the learner wants it — the
  //    press lands on the peeked panel, which is what the hover was asking for.
  await pinThroughPeek();
  await expect(window.locator('.sidebar')).toBeVisible();

  // 5. ...and its own toggle folds it away again for the rest of the commitment. This is where the
  //    fold's promise is measurable: pinned open, the sidebar's column is a column and the workspace
  //    is narrower for it; folded, that width is the workspace's, not a band of empty page.
  const pinned = await focusColumns();
  await window.getByTestId('sidebar-toggle').click();
  await expect(window.locator('.sidebar')).toBeHidden();
  const reFolded = await focusColumns();
  expect(pinned.workspaceWidth).not.toBeNull();
  expect(reFolded.workspaceWidth ?? 0).toBeGreaterThan((pinned.workspaceWidth ?? 0) + 190);
  expect(reFolded.workspaceLeft ?? 0).toBeLessThan(pinned.workspaceLeft ?? 0);

  // 6. Focus over. The fold was deliberate, so it survives the session ending.
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
  await expect(window.locator('.sidebar')).toBeHidden();

  // 7. On a quiet screen, the same pair of controls folds and recalls at will.
  await pinThroughPeek();
  await window.getByTestId('sidebar-toggle').click();
  await expect(window.locator('.sidebar')).toBeHidden();

  //    Folded, the panel's own toggle is the pin, not a second collapse that does
  //    nothing: it says so, and the press does what it says.
  await window.getByTestId('sidebar-expand').hover();
  await expect(window.getByTestId('sidebar-toggle')).toHaveAttribute('aria-label', 'Show sidebar');
  await window.getByTestId('sidebar-toggle').click();
  await expect(window.getByTestId('sidebar-expand')).toBeHidden();
  await expect(window.locator('.sidebar')).toBeVisible();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Last, and it brings its own session, because it finishes by starting a step: any test after it
 * would inherit a different current task than the one it was written against.
 */
test('the plan closes the way a panel closes, and never covers the step it started', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();
  await stateIs('FOCUSED');

  const toggle = window.getByTestId('focus-plan-toggle');
  const plan = window.locator('.plan');

  // Closed until it is asked for. While a step runs, nothing is laid over the task.
  await expect(plan).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  // The trigger raises it.
  await toggle.click();
  await expect(plan).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  /*
   * It arrives as a sheet anchored to the bottom edge rather than to a corner, and it is centred.
   * "Closer to the bottom than to the top" is the property, not "entirely below the middle": a sheet
   * with four rows, the legend and a timeline is tall enough to cross the middle on purpose. The exact
   * offset is not asserted, because the sheet's own inset from the edge is a style choice; what is
   * asserted is that it is near the bottom and centred.
   */
  const sheet = await window.locator('.focus-plan[data-open]').evaluate((el) => {
    const box = el.getBoundingClientRect();
    return {
      top: box.top,
      bottom: box.bottom,
      left: box.left,
      right: box.right,
      // `document.documentElement`, not `window`: this module declares its own `window` for the
      // page handle, and it shadows the global even inside an `evaluate` callback.
      viewportHeight: document.documentElement.clientHeight,
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  expect(sheet.viewportHeight - sheet.bottom).toBeLessThan(100);
  expect(sheet.viewportHeight - sheet.bottom).toBeLessThan(sheet.top);
  expect(Math.abs(sheet.left - (sheet.viewportWidth - sheet.right))).toBeLessThan(2);

  // And it rises into place: that motion is what makes it a card that arrives rather than a jump.
  await expect
    .poll(() =>
      window.locator('.focus-plan[data-open]').evaluate((el) => getComputedStyle(el).animationName),
    )
    .toBe('plan-rise');

  // Escape lowers it and hands focus back to the control that raised it. A panel that can be
  // opened from the keyboard and not closed from it is the trap this replaces: while it was a
  // `<details>`, the summary was the only affordance that could close it.
  await window.keyboard.press('Escape');
  await expect(plan).toBeHidden();
  await expect(toggle).toBeFocused();

  // A click anywhere else lowers it too.
  await toggle.click();
  await expect(plan).toBeVisible();
  await window.getByTestId('tasks-completed').click();
  await expect(plan).toBeHidden();

  // And starting a step lowers it without being asked, so the step it just started is not behind
  // the card — the reason the plan was unusable during a step.
  await toggle.click();
  await expect(plan).toBeVisible();
  await window.locator('.plan').getByTestId('start-task').first().click();
  await expect(plan).toBeHidden();
  await expect(window.getByTestId('task-title')).toBeVisible();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * The sheet is anchored to the bottom edge and the step is laid out from the top, so on an ordinary
 * window the sheet's top edge lands across the step's own controls. Measured on 1157x732 before this
 * was fixed: "Start for 3 minutes" and the sheet's summary were painted through each other over 148x32
 * px of the button, and the step's time note shared its pixels with the first block's title.
 *
 * `elementFromPoint` is the assertion because the failure is a layering one: a covered button is not
 * pressable, whatever the DOM order says, and a screenshot of it looks like a button that is there.
 */
test('the open plan never covers the step it describes', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await stateIs('READY');

  await window.getByTestId('focus-plan-toggle').click();
  await expect(window.locator('.plan')).toBeVisible();

  const start = window.getByTestId('start-task').first();
  await expect
    .poll(() =>
      start.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const under = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return under === el || el.contains(under);
      }),
    )
    .toBe(true);

  // And pressing it does what it says, with the sheet open: the press lands, the step starts, and the
  // sheet gets out of the way as it does for any step.
  await start.click();
  await stateIs('FOCUSED');
  await expect(window.locator('.plan')).toBeHidden();
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Last as well: it finishes by completing a step, which leaves a different current task and a
 * different count behind than the tests above were written against.
 */
test('finishing a step arrives once, and says nothing that accumulates', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();
  await stateIs('FOCUSED');

  await window.getByTestId('complete-task').click();

  const confirmation = window.locator('.focus-task--complete');
  await expect(confirmation).toBeVisible();

  /*
   * It arrives rather than swapping in — asserted on the computed animation, because a screenshot
   * cannot tell "animated" from "instant", and this motion is the whole of what #73 asks for.
   */
  await expect
    .poll(() => confirmation.evaluate((el) => getComputedStyle(el).animationName))
    .toBe('step-done-in');
  await expect
    .poll(() =>
      confirmation.locator('.eyebrow').evaluate((el) => getComputedStyle(el).animationName),
    )
    .toBe('step-done-mark');

  /*
   * The next step is usable from the first frame: the motion is decoration, not a gate.
   */
  const next = confirmation.getByTestId('start-task');
  await expect(next).toHaveAccessibleName('Start next step');
  await expect(window.getByRole('main')).toHaveCount(1);
  const upcoming = await confirmation.getByTestId('task-title').innerText();
  await expect(next).toBeEnabled();

  /*
   * And a digit anywhere in here would be a count. Counting, streaks and anything else that
   * accumulates are what `docs/focus-redesign-research.md` rules out, so the confirmation is
   * checked for saying one thing and offering the next instead.
   */
  expect(await confirmation.innerText()).not.toMatch(/\d/);

  await next.click();
  await stateIs('FOCUSED');

  await expect(window.getByTestId('task-title')).toHaveText(upcoming);

  // Reduced motion: the same confirmation, arriving at once instead of rising.
  await window.emulateMedia({ reducedMotion: 'reduce' });
  await window.getByTestId('complete-task').click();
  await expect(confirmation).toBeVisible();
  await expect
    .poll(() => confirmation.evaluate((el) => getComputedStyle(el).animationName))
    .toBe('none');
  await expect(window.getByTestId('task-title')).toBeVisible();
  await window.emulateMedia({ reducedMotion: 'no-preference' });

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Last, and it needs nothing that came before it: the import form lives on Home and the check is
 * about a control's state rather than a session.
 */
test('the import form asks for a file name instead of failing on the channel', async () => {
  await clickSidebarLink('Home');

  const name = window.getByTestId('import-file-name');
  const submit = window.getByTestId('import-submit');
  const reason = window.getByTestId('import-needs-name');

  /*
   * Wait for the form to finish binding, not merely for the button to look enabled.
   *
   * An unbound `<button>` is enabled by default, so `toBeEnabled` can pass before Angular
   * has applied `[value]`, `[disabled]`, or `(input)`. Filling in that window writes into
   * a control nothing is listening to: the signal keeps `notes.md`, the first change
   * detection restores the value, and the button never disables. That race is why this
   * test went red locally while CI stayed green — the test before it leaves the renderer
   * busy enough that a machine-dependent amount of work lands between navigation and
   * fill. Waiting for the value and the label is the precondition this test always
   * assumed ("the field arrives holding one"), not a widened timeout.
   */
  await expect(name).toHaveValue('notes.md');
  await expect(submit).toHaveText('Import');

  /*
   * The form arrives with a name and nothing else, so the press is off until there is material: the
   * text box no longer ships a paragraph of the demo course, whose import made a second course
   * called "Rotations" and taught nobody anything.
   */
  await expect(submit).toBeDisabled();

  await expect(name).toBeHidden();
  await window.locator('.paste-fallback summary').click();
  // Clearing the name is refused here, in words, rather than travelling to the main process and
  // coming back as a validation error naming the IPC channel.
  await name.fill('');
  await expect(submit).toBeDisabled();
  await expect(reason).toHaveText('Give the file a name first.');

  // Whitespace is not a name either.
  await name.fill('   ');
  await expect(submit).toBeDisabled();

  // A name the parser cannot place has the same answer in the same place: `typed.rst` used to be
  // sent and answered with `Error invoking remote method 'focusloop:material:import': …`.
  await name.fill('typed.rst');
  await expect(submit).toBeDisabled();
  await expect(reason).toHaveText('Use a .txt or .md name.');

  // And with the name answered, what is missing is the text.
  await name.fill('notes.md');
  await expect(submit).toBeDisabled();
  await expect(reason).toHaveText('Drop a file, or paste the text first.');

  /*
   * Nothing may be laid over this button once a running session has pushed the form down. A press
   * has to land on the button: `elementFromPoint` asks the document what is actually at that pixel,
   * which no z-order or `pointer-events` mistake can talk its way out of.
   */
  await submit.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      submit.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const under = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return under === el || el.contains(under);
      }),
    )
    .toBe(true);

  /*
   * And the import it guards actually goes through: no channel error, and a result to show.
   *
   * The text comes from the paste box, which is where material comes from when it is not a file —
   * the form no longer arrives holding a paragraph of the demo course, because importing that
   * paragraph made a second course called "Rotations" and taught nobody anything.
   */

  await window
    .locator('.paste-fallback textarea')
    .fill('# Rotations\n\nA rotation restructures three nodes while preserving the order.\n');
  await expect(submit).toBeEnabled();
  await expect(reason).toBeHidden();
  await submit.click();
  await expect(window.locator('.banner--error')).toHaveCount(0);
  await expect(window.getByTestId('import-summary')).toBeVisible();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

test('a file on the machine can be imported without typing any of it out', async () => {
  await clickSidebarLink('Home');

  const picker = window.getByTestId('import-pick-file');
  const name = window.getByTestId('import-file-name');
  const notice = window.getByTestId('import-pick-notice');
  const submit = window.getByTestId('import-submit');

  /*
   * The file chooser itself cannot be driven from here — it belongs to the operating system — but the
   * input it hangs off can be, and that input is the part the app is responsible for. This is the
   * journey that did not exist before: there was no way to bring a file in short of opening it
   * elsewhere, selecting all of it, and pasting it back into the textarea.
   */
  await picker.setInputFiles({
    name: 'rotations.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(
      '# Rotations\n\nA rotation restructures three nodes while preserving the in-order sequence.\n\n## Left rotation\n\nA left rotation moves the pivot down and to the right.\n',
    ),
  });

  // Both the name and the text came out of the file, so neither had to be typed.
  await expect(name).toHaveValue('rotations.md');
  await expect(notice).toBeHidden();

  await submit.click();
  await expect(window.locator('.banner--error')).toHaveCount(0);
  await expect(window.getByTestId('import-summary')).toBeVisible();

  /*
   * A file that is not text is turned away where it was chosen, in words, and changes nothing: the
   * course that was just imported is still the one waiting to be imported. Left to the parser this
   * would have become a course with no concepts in it, which reads as success.
   */
  await picker.setInputFiles({
    name: 'archive.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]),
  });

  await expect(notice).toBeVisible();
  await expect(name).toHaveValue('rotations.md');
  await expect(window.getByTestId('import-summary')).toBeVisible();
});

/*
 * The other half of "a file goes here": a file dragged onto the zone.
 *
 * The zone is the card's whole way in, and a drop target that only responds to a click is half a drop
 * target. The drag is assembled in the page, because there is no way to drag a path from outside the
 * window — and the two things worth proving are the ones a person sees: the zone says it will take the
 * file while it is over it, and the file that lands is read exactly as a chosen one is.
 */
test('a file dragged onto the zone is taken, and the zone says so before it is dropped', async () => {
  await clickSidebarLink('Home');

  const zone = window.getByTestId('import-dropzone');
  const name = window.getByTestId('import-file-name');
  const picked = window.getByTestId('import-picked');

  await expect(zone).toBeVisible();
  await expect(zone).not.toHaveClass(/is-dragging/);

  const dataTransfer = await window.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(['# Stacks\n\nA stack keeps the most recent thing on top.\n'], 'stacks.md', {
        type: 'text/markdown',
      }),
    );
    return transfer;
  });

  await zone.dispatchEvent('dragover', { dataTransfer });
  await expect(zone).toHaveClass(/is-dragging/);

  await zone.dispatchEvent('drop', { dataTransfer });
  await expect(zone).not.toHaveClass(/is-dragging/);

  // The row names the file and its weight; the name field followed it, untyped.
  await expect(picked).toBeVisible();
  await expect(picked).toContainText('stacks.md');
  await expect(picked).toContainText('KB');
  await expect(name).toHaveValue('stacks.md');

  // And removing it empties the form rather than leaving a name with no text behind it.
  await window.getByTestId('import-clear-file').click();
  await expect(picked).toBeHidden();

  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * Last, and for a different reason than the fold test above: this one starts a session of its own and
 * finishes by ending it, so it has to run after everything that needs a session. It cannot disturb the
 * Chinese test's intervention budget — that budget is counted per session, and this test begins a new
 * one — but it does leave no session running, which is the state this file has to end in.
 */
test('the reason the learner gives is answered according to which kind of stuck it is', async () => {
  /*
   * The one producer of the reason this whole slice acts on.
   *
   * The policy's own tests prove the *rule* by handing it an event they wrote themselves, which is how
   * a rule can be right while the app can never reach it: the reason has to be produced by something a
   * learner can press. Deleting the six reason buttons leaves every unit suite green, so the button is
   * pressed here, in the built app, and the answer is read back off the panel.
   */
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  /*
   * The keyboard has to be able to get in as well as out. Opening the chooser replaces the trigger with
   * the group, so the focused element is destroyed; without moving focus, the learner is left on the
   * body and has to tab from the top of the document to reach the six reasons. Focus goes to the group,
   * which is what carries the question.
   */
  await window.getByTestId('focus-stuck').click();
  await expect(window.getByTestId('stuck-reasons')).toBeFocused();
  await expect(window.getByTestId('stuck-tired')).toBeVisible();
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('stuck-tired')).toBeHidden();
  await expect(window.getByTestId('focus-stuck')).toBeFocused();

  // "Tired" is answered with a rest, and with the learner's own words in the second person — not the
  // first-person label of the button that was pressed.
  await window.getByTestId('focus-stuck').click();
  await window.getByTestId('stuck-tired').click();
  await expect(window.getByTestId('stuck-tired')).toBeHidden();

  /*
   * Answering destroys the button that was pressed, so the focus has to land somewhere here too. Without
   * this the keyboard is on the body, and the learner who needs the suggestion is the one who has to tab
   * past the whole page to reach "Show me".
   */
  await expect(window.getByTestId('focus-stuck')).toBeFocused();

  const agent = window.getByTestId('agent-offered');
  await expect(agent).toBeVisible();
  await expect(agent).toHaveAttribute('data-action', 'BREAK');
  await expect(agent).toContainText('You said you had not got the energy for it.');
  await expect(agent).not.toContainText("I haven't got the energy for it");

  // Accepting a BREAK reveals its bounded local plan and pauses the live focus timer.
  const timer = window.locator('.focus-clock__value');
  const beforeBreak = await timer.innerText();
  await expect(timer).not.toHaveText(beforeBreak, { timeout: 2_000 });
  await agent.getByRole('button', { name: 'Try this', exact: true }).click();
  const activeRescue = window.getByTestId('agent-accepted');
  await expect(activeRescue).toBeVisible();
  await expect(activeRescue.locator('.agent__plan li')).toHaveCount(2);
  await expect(window.locator('.focus-workspace')).toHaveAttribute('data-phase', 'paused');
  const duringBreak = await timer.innerText();
  await new Promise((resolveWait) => setTimeout(resolveWait, 1_100));
  await expect(timer).toHaveText(duringBreak);
  await activeRescue.getByRole('button', { name: 'Continue' }).click();
  await expect(activeRescue).toBeHidden();
  await expect(window.locator('.focus-workspace')).toHaveAttribute('data-phase', 'active');

  // A different kind of stuck is answered differently, which is the premise of asking at all.
  await window.getByTestId('focus-stuck').click();
  await window.getByTestId('stuck-do-not-understand').click();
  await expect(agent).toBeVisible();
  await expect(agent).toHaveAttribute('data-action', 'EXAMPLE');
  await expect(agent).toContainText('You said reading it was not making sense.');

  // The other accepted route uses the same offered → plan → continue lifecycle.
  await agent.getByRole('button', { name: 'Try this' }).click();
  await expect(window.getByTestId('agent-accepted').locator('.agent__plan li')).toHaveCount(2);
  await window.getByTestId('agent-accepted').getByRole('button', { name: 'Continue' }).click();
  await expect(agent).toBeHidden();

  await expect(window.locator('.banner--error')).toHaveCount(0);

  // The chooser does not come back on its own: it was answered, and the answer is a thing that has
  // happened rather than a mode the control stays in.
  await expect(window.getByTestId('stuck-tired')).toBeHidden();
  await expect(window.getByTestId('focus-stuck')).toBeVisible();

  /*
   * And it does not outlive the step it is about. The chooser is drawn inside the running-task branch
   * with the step's own controls, so leaving it open across a task change used to put the question on
   * screen over the *next* step — with the trigger for asking about that step hidden behind it.
   *
   * The assertion is after the next step starts, and not after the button that finishes the current
   * one: finishing a step leaves the running-task branch altogether, so the chooser is unmounted by the
   * phase change there whether or not anything closed it, and a check made at that point passes for the
   * wrong reason. Starting the next step is where the branch comes back.
   */
  await window.getByTestId('focus-stuck').click();
  await expect(window.getByTestId('stuck-reasons')).toBeVisible();
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();
  await expect(window.getByTestId('stuck-reasons')).toBeHidden();
  await expect(window.getByTestId('focus-stuck')).toBeVisible();

  // Left as it was found, so a re-run of this file does not start from a session.
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * The short tier is the one length an e2e can reach, because the demo command's interruption is 30
 * seconds and the boundary is fifteen minutes. What it changes is visible: a short card lists one
 * item per column even when more is done, which is the difference between "where was I" and a
 * summary. Medium and long need a gap no test can wait for; the eval scenarios and the unit tests
 * hold those (AG5.3-5.5).
 */
test('a short interruption resumes into one line, not a summary', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();

  await fireDemoEvent(window, 'distraction');
  await fireDemoEvent(window, 'return');

  const resume = window.getByRole('region', { name: 'Resume where you left off', exact: true });
  await expect(resume).toBeVisible();
  // Two tasks are done; the card names one, because the learner was away a minute and not a week.
  await expect(window.getByTestId('resume-done').locator('li')).toHaveCount(1);

  await window.getByTestId('resume-continue').click();
  await expect(resume).toBeHidden();

  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * The long tier, which a test cannot wait for: the demo interruption is 30 seconds, so the absence
 * says how long it was instead (#192). The number comes from the policy config — this test restates
 * neither fifteen minutes nor twenty-four hours, it asks for the boundary itself, which is the exact
 * edge the policy counts as long.
 *
 * Driven through the preload rather than a bar button, because the duration is a parameter and the
 * bar has no way to carry one; `globalThis` because this file's Playwright page is called `window`.
 */
test('an absence as long as the policy boundary resumes with the refresher', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  await fireDemoEvent(window, 'distraction');
  const state = await window.evaluate(async (durationMs) => {
    const snapshot = await globalThis.focusloop.getCurrentSession();
    const response = await globalThis.focusloop.simulate({
      command: 'return',
      sessionId: snapshot!.session.id,
      durationMs,
    });
    return response.state;
  }, DEFAULT_RESUME_POLICY_CONFIG.longThresholdMs);
  expect(state).toBe('INTERRUPTED');

  const resume = window.getByRole('region', { name: 'Resume where you left off', exact: true });
  await expect(resume).toBeVisible();
  // The refresher is the one thing only the long card carries, and it is why the tier exists.
  await expect(window.getByTestId('resume-refresher')).toBeVisible();
  await expect(window.locator('.banner--error')).toHaveCount(0);

  await window.getByTestId('resume-continue').click();
  await expect(resume).toBeHidden();

  await clickSidebarLink('Focus Session');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * MICRO_START is the one action that changes the task rather than adding words to it (#171), and the
 * change is worth nothing unless it reaches the card the learner is reading: the assertion is on the
 * rendered task, not on the engine that computed it.
 */
test('accepting MICRO_START narrows the task to its first step, for two minutes', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  // The running task has to own the panel before its title is read, or the read races the start.
  await expect(window.locator('.focus-task--active')).toBeVisible();
  const title = await window.getByTestId('task-title').innerText();
  const instructions = window.locator('.focus-task__instructions');
  const wholeTask = await instructions.innerText();
  expect(wholeTask.length).toBeGreaterThan(0);

  await window.getByTestId('focus-stuck').click();
  await window.getByTestId('stuck-cannot-start').click();
  // The suggestion is answered where it appears — in the step it is about, since the focus screen's bottom
  // slot carries the return card and nothing else.
  const offered = window.getByTestId('agent-offered');
  await expect(offered).toHaveAttribute('data-action', 'MICRO_START');
  await offered.getByRole('button', { name: 'Try this', exact: true }).click();
  await expect(window.getByTestId('agent-accepted')).toBeVisible();

  // The same task, presented as the one step its own concept starts with — and its own two minutes.
  await expect(window.getByTestId('task-title')).toHaveText(title);
  await expect(instructions).toHaveText('in-order traversal is sorted');
  await expect(instructions).not.toHaveText(wholeTask);
  await expect(window.locator('.focus-task__meta')).toContainText('about 2 min');

  /*
   * And getting interrupted while narrowed resumes into the narrowed step (AG5.6), at its own
   * estimate. The card used to be built from the stored course, so it promised the whole task's three
   * minutes over a screen showing two — which is the one number on that card a learner can be misled
   * by, since it is what they plan the next few minutes around.
   */
  await fireDemoEvent(window, 'distraction');
  await window.waitForTimeout(300);
  await fireDemoEvent(window, 'return');
  const resume = window.getByRole('region', { name: 'Resume where you left off', exact: true });
  await expect(resume).toBeVisible();
  await expect(window.getByTestId('resume-step')).toContainText('in-order traversal is sorted');
  await expect(resume.locator('.pill')).toHaveText('2 min');
  await window.getByTestId('resume-continue').click();
  await expect(resume).toBeHidden();
  await expect(instructions).toHaveText('in-order traversal is sorted');

  // Continuing hands the whole task back, which is the learner saying they want the rest of it after
  // all — and it is not an undo, because the task was never rewritten in the first place.
  await window.getByTestId('agent-accepted').getByRole('button', { name: 'Continue' }).click();
  await expect(instructions).toHaveText(wholeTask);
  await expect(window.locator('.focus-task__meta')).not.toContainText('about 2 min');

  // The step is what the learner finishes, so the task after it must be its own self again.
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();
  await expect(instructions).not.toHaveText('in-order traversal is sorted');

  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * SIMPLIFY is the other half of AG2's task rewrite (#172): MICRO_START narrows the task to one step,
 * and SIMPLIFY takes it apart into the steps it is made of. The steps are the ones its own concept is
 * grounded in, in the order the course lists them, and the estimate the learner reads is their total.
 */
test('accepting SIMPLIFY splits the task into the steps it is made of', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  // The split needs a task long enough to hold more than one step, so the two shorter ones go first.
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();

  /*
   * `startQuick` starts the task asynchronously: the panel that says "next up" is still mounted for the
   * round trip, and once the session's current task is the new one, that preview names the task *after*
   * it. Reading the title before the running task takes the panel therefore reads the wrong task's name
   * — intermittently, because it is a race, which is how this failed about one run in three.
   */
  await expect(window.locator('.focus-task--active')).toBeVisible();
  const title = await window.getByTestId('task-title').innerText();
  const instructions = window.locator('.focus-task__instructions');
  const wholeTask = await instructions.innerText();
  await expect(window.locator('.focus-task__meta')).toContainText('about 6 min');

  await window.getByTestId('focus-stuck').click();
  await window.getByTestId('stuck-too-big').click();
  const offered = window.getByTestId('agent-offered');
  await expect(offered).toHaveAttribute('data-action', 'SIMPLIFY');
  await offered.getByRole('button', { name: 'Try this', exact: true }).click();
  await expect(window.getByTestId('agent-accepted')).toBeVisible();

  // The same task, presented as its concept's own key points — and at the steps' total, not the
  // six-minute estimate the whole task carries. The pattern tolerates the blank line between steps
  // because it is text in one paragraph, and matching it exactly would pin the markup rather than the
  // plan.
  await expect(window.getByTestId('task-title')).toHaveText(title);
  await expect(instructions).toHaveText(
    /^left rotation moves the pivot down-right\s+rotations are O\(1\)$/,
  );
  await expect(instructions).not.toHaveText(wholeTask);
  await expect(window.locator('.focus-task__meta')).toContainText('about 4 min');

  // Continuing hands the whole task back, exactly as it does for a narrow.
  await window.getByTestId('agent-accepted').getByRole('button', { name: 'Continue' }).click();
  await expect(instructions).toHaveText(wholeTask);
  await expect(window.locator('.focus-task__meta')).toContainText('about 6 min');

  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * "I did it and it came out wrong" and "I knew it and it is gone" are different kinds of stuck with the
 * same answer, a HINT (AG2), and the earlier tests reach the other four reasons. This one closes the set
 * and then reads the result back from the dashboard (AG2.8): the evaluator is only worth having if the
 * learner can see what it concluded.
 */
test('both remaining reasons are answered with a hint, and the dashboard reports how it went', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  for (const reason of ['went-wrong', 'cannot-recall'] as const) {
    await window.getByTestId('focus-stuck').click();
    await window.getByTestId(`stuck-${reason}`).click();
    const agent = window.locator('.agent');
    await expect(agent).toBeVisible();
    await expect(agent).toHaveAttribute('data-action', 'HINT');
    await agent.getByRole('button').first().click();
    const accepted = window.getByTestId('agent-accepted');
    await expect(accepted).toBeVisible();
    await expect(accepted.locator('.agent__plan li')).toHaveCount(2);
    await accepted.getByRole('button', { name: 'Continue' }).click();
    await expect(accepted).toBeHidden();
  }

  await openMoreData(window);
  const row = window.locator('[data-testid="rescue-row"][data-action="HINT"]');
  await expect(row).toBeVisible();
  // Asking again on the same step inside the window is what the evaluator calls repeated help, so the
  // first hint did not help and the second, which nothing followed, did.
  await expect(row.getByTestId('rescue-rate')).toHaveText('Helped 1 of 2');
  await expect(row.getByTestId('rescue-counts')).toContainText('asked again 1');

  await clickSidebarLink('Focus Session');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

test('the tutor asks the main process, and says so when no model is connected', async () => {
  // The previous test leaves the app on the focus screen with no session — "No session running" and no
  // course list — so the session has to be started from the home screen, as the other tests do.
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  // Same race as above: the title is read once the running task owns the panel.
  await expect(window.locator('.focus-task--active')).toBeVisible();
  // Read off the screen rather than written here: the assertion below is that the fallback names the step
  // the question was about, and a title typed into the test would be a second copy of the demo course.
  const stepTitle = (await window.getByTestId('task-title').innerText()).trim();

  await window.getByTestId('tutor-entry').click();
  await expect(window.getByTestId('tutor-panel')).toBeVisible();

  /*
   * The panel stays inside the window, and it opens on the side where it fits. That is the whole of the fix
   * — it used to be pinned below, where this control sits near the bottom edge, so it hung off the window
   * with its question box half outside — and until this line nothing checked it: the placement was measured,
   * applied as a class, and never read back, so the suite passed whether the component measured the right
   * element, the wrong one, or never measured at all.
   *
   * Which side is expected is derived from the geometry measured here, not written into the test. Writing
   * `'above'` is what this test did first, and the Windows runner answered `'below'`: the panel's height
   * follows the length of its text, the two runners lay that text out at different sizes, and the side
   * flips with it. An assertion that only holds on the machine it was written on tests that machine.
   */
  const panel = window.getByTestId('tutor-panel');
  const panelBox = await panel.boundingBox();
  const anchorBox = await window.getByTestId('tutor-entry').boundingBox();
  /*
   * Asked of the page rather than the test: an Electron window has no viewport for `viewportSize()` to
   * report, and it returns null there. `globalThis` rather than `window` because this file's Playwright
   * page is called `window` and shadows the DOM global inside this callback — which the typecheck caught
   * after the runtime did not, since Playwright runs these files without checking them.
   */
  const viewportHeight = await window.evaluate(() => globalThis.innerHeight);
  if (panelBox === null || anchorBox === null) {
    throw new Error('the panel and the control it hangs from must both be laid out');
  }

  // Inside the window: the property a learner notices, and the one the pinned-below panel broke.
  expect(panelBox.y, 'the panel starts inside the window').toBeGreaterThanOrEqual(0);
  expect(panelBox.y + panelBox.height, 'the panel ends inside the window').toBeLessThanOrEqual(
    viewportHeight + 1,
  );

  // Beside its control, not over it: a panel overlapping the control it belongs to would mean the component
  // measured something that is not the control.
  const placement = await panel.getAttribute('data-placement');
  if (placement === 'above') {
    expect(panelBox.y + panelBox.height, 'an above panel ends at its control').toBeLessThanOrEqual(
      anchorBox.y + 1,
    );
  } else {
    expect(placement, 'below is the only other side').toBe('below');
    expect(panelBox.y, 'a below panel starts at its control').toBeGreaterThanOrEqual(
      anchorBox.y + anchorBox.height - 1,
    );
  }

  /*
   * And the side the geometry asked for. The stylesheet's gap between panel and control is the only number
   * restated here; the branches are the rule's two unambiguous halves, and the cramped tie-break — neither
   * side fits — is posed directly in `panel-placement.spec.ts`, which needs no window. Exactly one branch
   * runs: the panel is never short enough for both sides.
   */
  const gap = 8;
  const roomBelow = viewportHeight - (anchorBox.y + anchorBox.height) - gap;
  const roomAbove = anchorBox.y - gap;
  if (roomBelow >= panelBox.height) {
    expect(placement, 'a panel with room below opens below').toBe('below');
  } else if (roomAbove >= panelBox.height) {
    expect(placement, 'a panel without room below opens above').toBe('above');
  }

  /*
   * Ask is disabled until a mode is chosen *and* something is written. The engine refuses an empty question
   * with `no-question` and a sentence, which is right for a caller that sends one — and the wrong thing to
   * let a learner do, because a button that can only ever produce a refusal should not be pressable.
   */
  await expect(window.getByTestId('tutor-ask')).toBeDisabled();
  await window.getByTestId('tutor-mode-HINT').click();
  await expect(window.getByTestId('tutor-ask')).toBeDisabled();
  await window.getByTestId('tutor-question').fill('why does the colour change?');
  await expect(window.getByTestId('tutor-ask')).toBeEnabled();

  await window.getByTestId('tutor-ask').click();

  /*
   * This build has no model, so the whole chain really runs and ends in the fallback: the renderer sent
   * the question and nothing else, the engine built a prompt, refused to call the offline provider rather
   * than paying for two calls and getting no answer, and returned `no-model` with a sentence and the step
   * the question was about.
   */
  const result = window.getByTestId('tutor-result');
  await expect(result).toBeVisible();
  await expect(result).toContainText('No answer this time');
  await expect(result).toContainText('No model is connected');
  await expect(result).toContainText(stepTitle);

  // A fallback is not a dead end: the step it was asked about is still on the screen behind it.
  await expect(window.getByTestId('task-title')).toBeVisible();
  await expect(window.locator('.banner--error')).toHaveCount(0);

  /*
   * Escape closes the panel, from inside it — which is where the binding is and where the learner is when
   * they want it. Both halves are asserted, because the comment on `onEscape` says the key reaches the panel
   * only from within it, and a comment that describes the boundary is only worth writing if something fails
   * when the boundary moves: the second press is made with focus on the page, and the panel stays up.
   *
   * What is *not* asserted here is the plan card behind the panel, because the plan is drawn over the button
   * that opens the panel and the panel is drawn over the plan's toggle: the two cannot both be open through
   * clicks, so "Escape did not close the plan as well" has no state to be asserted in. The handler still
   * stops the event for the case where they could.
   */
  await window.getByTestId('tutor-question').press('Escape');
  await expect(window.getByTestId('tutor-panel')).toBeHidden();
  await window.getByTestId('tutor-entry').click();
  await expect(window.getByTestId('tutor-panel')).toBeVisible();
  /*
   * Focus is moved off the panel without pressing anything on the page. The panel opens above the control
   * row once there is no room below it, and what it then sits over is the step's own title — so a click
   * aimed at that title tests the layout rather than the thing being asserted, which is where focus is.
   */
  await window.getByTestId('tutor-question').evaluate((element) => element.blur());
  await window.keyboard.press('Escape');
  await expect(window.getByTestId('tutor-panel')).toBeVisible();

  // Closed again before the plan is opened: the panel covers the plan's toggle, so the click that opens the
  // plan has to happen while the panel is down.
  await window.getByTestId('tutor-close').click();
  await expect(window.getByTestId('tutor-panel')).toBeHidden();
  await window.getByTestId('focus-plan-toggle').click();
  await expect(window.getByTestId('plan-remaining')).toBeVisible();
  await window.getByTestId('focus-plan-toggle').click();

  // Re-opening on the same step shows the same answer: it is about *this* step, so it is still true.
  await window.getByTestId('tutor-entry').click();
  await expect(window.getByTestId('tutor-result')).toBeVisible();

  /*
   * And it does not outlive the step it is about. The panel is destroyed and re-created when the step
   * changes, so this is not about the component's own state — it is about the answer the *service* is
   * holding, which used to be cleared only when the whole session ended. The check is after the next step
   * starts, because finishing one leaves the running-task branch altogether.
   */
  await window.getByTestId('tutor-close').click();
  await window.getByTestId('complete-task').click();
  await window.getByTestId('start-task').first().click();
  await window.getByTestId('tutor-entry').click();
  await expect(window.getByTestId('tutor-panel')).toBeVisible();
  await expect(window.getByTestId('tutor-result')).toBeHidden();

  await window.getByTestId('tutor-close').click();
  await expect(window.getByTestId('tutor-panel')).toBeHidden();
  await expect(window.getByTestId('tutor-entry')).toBeVisible();

  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

test('an active focus commitment survives leaving and returning to the route', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  // Leaving the lazy focus component must not reset the renderer-local commitment.
  await clickSidebarLink('Home');
  await clickSidebarLink('Focus Session');

  await expect(window.getByRole('button', { name: 'Pause' })).toBeVisible();
  const value = window.locator('.focus-clock__value');
  const afterReturn = await value.innerText();
  await expect.poll(() => value.innerText(), { timeout: 5_000 }).not.toBe(afterReturn);
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

test('a suggestion is stored only after the on-screen confirmation; a stale confirmation says why', async () => {
  const active = await window.evaluate(() => globalThis.focusloop.getCurrentSession());
  if (active !== null) {
    await window.evaluate(async (sessionId) => {
      await globalThis.focusloop.endSession({ sessionId, reason: 'user' });
    }, active.session.id);
  }
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();
  const current = await window.evaluate(() => globalThis.focusloop.getCurrentSession());
  expect(current).not.toBeNull();
  const sessionId = current!.session.id;
  // Fixture observations only: the test never inserts learner_preferences. The write being tested
  // must come from the actual suggestion button and confirmation dialog, across the real IPC.
  const seed = (minutes: number, count: number): void => {
    const db = new DatabaseSync(join(userDataDir, 'focusloop.sqlite'));
    try {
      const insert = db.prepare(`INSERT INTO agent_proposals
        (id, session_id, kind, payload, proposed_at, expires_at, proposal_hash,
         state_fingerprint, idempotency_key, created_by, status, executed_at, event_id)
        VALUES (?, ?, 'reversible-write', ?, ?, ?, 'fixture', 'fixture', ?, 'e2e', 'executed', ?, ?)`);
      for (let n = 0; n < count; n += 1) {
        const id = `preference-e2e-${minutes}-${n}`;
        const at = new Date().toISOString();
        insert.run(
          id,
          sessionId,
          JSON.stringify({
            rewrite: { taskId: current!.session.currentTaskId, estimatedMinutes: minutes },
          }),
          at,
          '2126-01-01T00:00:00.000Z',
          id,
          at,
          id,
        );
      }
    } finally {
      db.close();
    }
  };
  const refresh = async (): Promise<void> => {
    await window.evaluate(async (sessionId) => {
      const snapshot = await globalThis.focusloop.getCurrentSession();
      await globalThis.focusloop.dispatchEvent({
        sessionId,
        type: 'TASK_STARTED',
        source: 'user',
        payload: { taskId: snapshot!.session.currentTaskId! },
      });
    }, sessionId);
    await clickSidebarLink('Home');
    await openMoreData(window);
  };
  seed(2, 3);
  await refresh();
  const suggestion = window.getByTestId('suggestion-row').first();
  await expect(suggestion).toContainText('3 samples');
  await expect(suggestion.getByTestId('suggestion-confirm')).toBeVisible();
  await suggestion.getByTestId('suggestion-confirm').click();
  const dialog = window.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(window.getByTestId('proposal-change')).toContainText('samples: 3');
  await expect(window.getByTestId('proposal-level')).toHaveText('Needs a quick confirmation');
  const before = await window.evaluate((id) => globalThis.focusloop.listPreferences(id), sessionId);
  expect(before.ok && before.preferences.length).toBe(0);
  await window.getByTestId('proposal-confirm').click();
  await expect(dialog).toBeHidden();
  await window.getByTestId('nav-settings').click();
  await expect(window.getByTestId('memory-preference-row')).toHaveCount(1);
  await expect(window.getByTestId('memory-preference-row')).toContainText('3 samples');
  await window.getByTestId('settings-close').click();
  await expect(window.getByTestId('suggestion-row')).toHaveCount(0);

  seed(1, 1);
  await refresh();
  await window.getByTestId('suggestion-confirm').first().click();
  await expect(dialog).toBeVisible();
  await window.evaluate(async (id) => {
    await globalThis.focusloop.dispatchEvent({
      sessionId: id,
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 'rbt-t2' },
    });
  }, sessionId);
  await window.getByTestId('proposal-confirm').click();
  await expect(window.getByTestId('proposal-refusal')).toContainText('changed');
  const after = await window.evaluate((id) => globalThis.focusloop.listPreferences(id), sessionId);
  expect(after.ok && after.preferences.length).toBe(1);
  await window.getByTestId('proposal-dismiss').click();
  await expect(dialog).toBeHidden();

  seed(3, 1);
  await refresh();
  await window.getByTestId('suggestion-confirm').first().click();
  await expect(dialog).toBeVisible();
  await window.getByTestId('proposal-dismiss').click();
  await expect(dialog).toBeHidden();
  await refresh();
  await expect(window.getByTestId('suggestion-row')).toHaveCount(0);
  const declined = await window.evaluate(
    (id) => globalThis.focusloop.listPreferences(id),
    sessionId,
  );
  expect(declined.ok && declined.preferences.length).toBe(1);
  await window.evaluate(async (id) => {
    await globalThis.focusloop.endSession({ sessionId: id, reason: 'user' });
  }, sessionId);
});

/*
 * Last in this file, and it has to be: this is the one test that deletes everything the tests above spent
 * the run storing, so anything after it *in this file* would be asserting against a first-run app. Every
 * other suite in this package launches against a temp `--user-data-dir` of its own, so the only state this
 * deletion can reach is what is above it here. Nothing but this comment enforces the order, which is why it
 * says only what is true.
 *
 * Being last is not the same as depending on what is above it, and this test does not: it stores the data it
 * asserts on itself, because a test that borrowed it would be reading a database Playwright is free to
 * replace when it restarts the worker. See the comment inside.
 *
 * It ends on a session, which is also what makes its last assertions the interesting ones: "back to a
 * first-run state without a restart" is only shown by the app still working afterwards, not by the screen
 * it redrew.
 */
test('the learner can find their data and delete all of it, without a restart', async () => {
  /*
   * The data the assertions below are about is stored here rather than borrowed from the tests above, and
   * the difference is not tidiness. `beforeAll` creates one profile for the file, but Playwright starts a
   * fresh worker — and calls `beforeAll` again, with a brand new profile — after a failed attempt, and the
   * suite has more than one test that can fail on CI (the import-form flake, #152). This test read 0 on CI
   * exactly that way: the only test that stores an interruption had run before the worker was recycled, so
   * the second attempt had a profile with almost nothing in it, and the first had one whose interruptions
   * came from a test that no longer shared its database. Storing an interruption here costs a second and
   * makes the precondition this test's own.
   */
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();
  await window.getByTestId('complete-task').click();
  await fireDemoEvent(window, 'distraction');
  await fireDemoEvent(window, 'return');
  // The interruption is stored when the state engine marks it, which is what the dashboard counts below.
  await stateIs('INTERRUPTED');
  await window.getByTestId('resume-continue').click();

  // The dashboard's aggregate over the current window, which is the app's own count of what the run has
  // stored. Read before the delete so that "the cancel changed nothing" is a comparison rather than a
  // second guess.
  await clickSidebarLink('Dashboard');
  const stored = window.getByTestId('insights-interruptions');
  await expect(stored).toBeVisible();
  const before = await stored.innerText();
  expect(
    Number(before),
    'the run stored interruptions; with 0 stored the checks below are vacuous',
  ).toBeGreaterThan(0);

  /*
   * The path is the app's, not the test's: it is compared against the profile this launch was given, which
   * is what `--user-data-dir` and `app.getPath('userData')` agree on. Compared by what each resolves to,
   * because more than one spelling names the same directory: Windows may report a different drive case
   * (`D:\a` for `d:\a`), and macOS resolves `/var/folders/…` to `/private/var/folders/…` — `/var` is a
   * symlink there, so Electron reports the target while `os.tmpdir()` keeps the name the test created. A
   * path that differs only in how it is spelled is not the defect this assertion is for; a path that
   * resolves somewhere else is, and it still fails here, spelled differently.
   */
  await window.getByTestId('nav-settings').click();
  const shownPath = window.getByTestId('data-path');
  await expect(shownPath).toBeVisible();
  const shown = (await shownPath.innerText()).trim();
  expect(resolvedPath(shown).toLowerCase()).toBe(resolvedPath(userDataDir).toLowerCase());

  /*
   * `data-open-folder` is present and is not pressed: the channel behind it hands the directory to the OS
   * file manager, and a test that presses it opens a File Explorer window on whatever machine is running
   * the suite. What the button can be held to from here is that it exists next to the path it acts on.
   */
  await expect(window.getByTestId('data-open-folder')).toBeEnabled();

  /*
   * The agent-memory section (AG7.5). A session is started when none is running, because the rows
   * are this session's memory and an empty refusal would assert nothing about them: with a session,
   * the row list shows what exists as metadata — source, scope, time, impact — and never content
   * (the engine spec scans for that; this test checks the screen reads it).
   *
   * The clear dialog is opened and cancelled, **not** confirmed: the history the deletion steps
   * below read back is exactly what a clear would erase, and a test that cleared it first would be
   * measuring its own wipe. The real clear is the engine spec's, through the tested path.
   */
  const memorySessionRunning = await window.evaluate(
    async () => (await globalThis.focusloop.getCurrentSession()) !== null,
  );
  if (!memorySessionRunning) {
    await window.getByTestId('settings-close').click();
    await clickSidebarLink('Home');
    await window.getByTestId('course-card').first().getByTestId('start-session').click();
    await clickSidebarLink('Dashboard');
    await window.getByTestId('nav-settings').click();
  }
  await expect(window.getByTestId('memory-section')).toBeVisible();
  await expect(window.getByTestId('memory-rows')).toBeVisible();
  // A fresh session has exactly one memory row: the event it started with.
  await expect(window.getByTestId('memory-row').first()).toContainText('Learning events');

  await window.getByTestId('memory-clear').click();
  const memoryDialog = window.getByTestId('memory-confirm-dialog');
  await expect(memoryDialog).toBeVisible();
  // The dialog says what will be lost — and what is not lost, which is the ADR's own line.
  await expect(memoryDialog).toContainText('course, tasks or results');
  await expect(memoryDialog).toBeFocused();
  await window.keyboard.press('Escape');
  await expect(memoryDialog).toBeHidden();
  await expect(window.getByTestId('memory-clear')).toBeFocused();

  /*
   * 1. A deletion that cannot happen is reported rather than performed.
   *
   * Windows-only, because that is the only platform where deleting a file another program has open fails:
   * POSIX unlinks it without complaint. The lock is a second connection from this process, which is what
   * another program with the database open looks like from the app's side — and it is a real SQLite
   * connection rather than `fs.open`, because Node opens files with `FILE_SHARE_DELETE` and a read handle
   * can be unlinked underneath itself.
   */
  if (process.platform === 'win32') {
    const other = new DatabaseSync(join(userDataDir, 'focusloop.sqlite'));
    try {
      await window.getByTestId('data-delete').click();
      await window.getByTestId('data-confirm').click();

      /*
       * The notice names the cause, and there is only ever one notice: a failure for any other reason would
       * raise a different message, and a success would raise the opposite one, so this single assertion
       * distinguishes all three outcomes.
       */
      await expect(window.getByTestId('data-notice')).toContainText('open in another program');
    } finally {
      other.close();
    }

    /*
     * And the data is still there, read back rather than assumed. Leaving and re-entering the dashboard is
     * what makes this a read of the database rather than of a screen the failed delete never touched: the
     * page asks for its window again when it is created.
     */
    await window.getByTestId('settings-close').click();
    await clickSidebarLink('Home');
    await clickSidebarLink('Dashboard');
    await expect(stored).toHaveText(before);
    await window.getByTestId('nav-settings').click();
  }

  // 2. The first press is a question, not a decision.
  await window.getByTestId('data-delete').click();
  const dialog = window.getByTestId('data-confirm-dialog');
  await expect(dialog).toBeVisible();

  // It says what will be lost, and where it lives.
  await expect(dialog).toContainText('courses');
  await expect(dialog).toContainText('session');
  await expect(dialog).toContainText('cannot be undone');
  await expect(window.getByTestId('data-confirm-path')).toContainText('focusloop.sqlite');

  /*
   * The keyboard contract, which is the whole of what `aria-modal="true"` claims: focus is inside the dialog
   * rather than on the page behind it, Tab wraps at both ends instead of escaping, and Escape cancels. The
   * dialog holds two buttons in document order (keep, then delete), so the wrap is checkable in both
   * directions. The non-modal resume card is asserted the same way; this is the same contract on the surface
   * that removes data.
   */
  await expect(dialog).toBeFocused();
  await window.keyboard.press('Tab');
  await expect(window.getByTestId('data-cancel')).toBeFocused();
  await window.keyboard.press('Shift+Tab');
  await expect(window.getByTestId('data-confirm')).toBeFocused();
  await window.keyboard.press('Tab');
  await expect(window.getByTestId('data-cancel')).toBeFocused();

  // 3. Cancelling leaves the data exactly where it was, and hands focus back to the button that opened it.
  await window.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(window.getByTestId('data-delete')).toBeFocused();
  await expect(stored).toHaveText(before);

  // 4. Confirming deletes it, and the app says so rather than showing a success it did not have.
  await window.getByTestId('data-delete').click();
  await window.getByTestId('data-confirm').click();

  await expect(dialog).toBeHidden();
  await expect(window.getByTestId('data-notice')).toContainText('has been deleted');
  await window.getByTestId('settings-close').click();

  /*
   * The stored history is gone, in the two places the app reports it. The activity panel falls back to its
   * empty state rather than to a row of zeros, so the count is absent rather than 0 — and the sidebar's own
   * summary, which is a separate reading of the same database, says nothing was recorded.
   */
  await expect(stored).toHaveCount(0);
  if (await window.locator('.sidebar').isHidden()) await pinThroughPeek();
  await expect(window.getByText('Nothing recorded today.')).toBeVisible();
  await expect(window.locator('.banner--error')).toHaveCount(0);

  // 5. Home is in its first-run state: nothing running, and the block that explains the app is back.
  await clickSidebarLink('Home');
  await expect(window.getByTestId('getting-started')).toBeVisible();
  await expect(window.getByText('No session running. Pick a course below to begin.')).toBeVisible();

  /*
   * 6. And the app still works, which is what "without a restart" means. The built-in course is still
   * there because it is the product's own content rather than the learner's, and a new session runs
   * against the database the delete left behind.
   */
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await stateIs('READY');
  await window.getByTestId('start-task').first().click();
  await stateIs('FOCUSED');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * The ambient layer (#57) is a preference the store owns and a sound the session owns, and only the
 * first half can be asserted here: a headless run has no audio device, so what is checked is what the
 * control reports — off before anyone asks, and then whatever the store answered. That round trip is
 * the point: `setAmbientSound` reflects `settings.ambientSound` from the main process, so the report
 * only moves if the channel, the preload payload and the stored word all agreed. Whether the layer
 * *should* be audible is `shouldPlayAmbient`, tested where it lives.
 */
test('the ambient layer is off until the learner asks for it, and the store answers the toggle', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  await window.getByTestId('start-task').first().click();

  const toggle = window.getByTestId('ambient-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(toggle).toHaveText('Quiet sound: off');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveText('Quiet sound: on');

  // Off again, reported by the store rather than by the click: the second press is a round trip too.
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  /*
   * And it is a quiet control rather than a second primary: the research document's rule is that the
   * layer never takes the task's level, and the class is what carries that. It also lives in the
   * session's own row of the topbar rather than in the task box, whose height is a contract against the
   * notice's reserved row (#77) and against where the tutor panel decides to open.
   */
  await expect(toggle).toHaveClass(/btn--quiet/);
  await expect(toggle).not.toHaveClass(/btn--primary/);

  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
  await expect(window.locator('.banner--error')).toHaveCount(0);
});

/*
 * The confirmation screen (#209): a structural proposal is something the learner sees and agrees to,
 * not something that happens to them. The proposal arrives on the event push — the one channel the
 * renderer already listens on — and the dialog shows the very object the confirmation is bound to:
 * the level, who asked, and what will change.
 */
test('a proposed change is confirmed on screen and lands in the log', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  /*
   * The log the learner reads lives on the record screen, and it stays readable while the offer is on
   * screen - which is the reason it is a route rather than a dialog. So that is where the ask must
   * appear, and where the two rows below are asserted.
   */
  await openMoreData(window);

  const proposed = await window.evaluate(async () => {
    const snapshot = await globalThis.focusloop.getCurrentSession();
    return globalThis.focusloop.proposeStructuralChange({
      sessionId: snapshot!.session.id,
      kind: 'structural-write',
      payload: { op: 'demo', taskId: 'rbt-t1' },
      createdBy: 'e2e',
      idempotencyKey: 'e2e-confirm-1',
    });
  });
  expect(proposed.proposal).not.toBeNull();
  expect(proposed.event).not.toBeNull();

  const dialog = window.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(window.getByTestId('proposal-level')).toHaveText('Needs your confirmation');
  await expect(window.getByTestId('proposal-why')).toHaveText('e2e');
  await expect(window.getByTestId('proposal-change')).toContainText('op: demo');
  await expect(window.getByTestId('proposal-change')).toContainText('taskId: rbt-t1');
  await expect(window.getByTestId('proposal-refusal')).toHaveCount(0);

  // The asking itself reaches the log before anything is confirmed.
  await expect(
    window.locator('[data-testid="timeline-row"] strong[title="AGENT_PROPOSAL_PROPOSED"]'),
  ).toBeVisible();

  await window.getByTestId('proposal-confirm').click();
  await expect(dialog).toBeHidden();

  // And the applying does too — refreshed by the renderer's own action, not by luck.
  await expect(
    window.locator('[data-testid="timeline-row"] strong[title="AGENT_PROPOSAL_EXECUTED"]'),
  ).toBeVisible();
  await expect(window.locator('.banner--error')).toHaveCount(0);

  await clickSidebarLink('Focus Session');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * Expiry is not a silent failure (#209): a proposal the learner did not confirm in time refuses
 * with the reason it names, on the screen that asked. `ttlMs` is the request's own field — the test
 * declares a short one rather than the app pretending time passed.
 */
test('a proposal that expires while it is on screen says so, with the reason', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();
  // On the record screen, so "no applied row exists" is a claim about the visible log.
  await openMoreData(window);

  await window.evaluate(async () => {
    const snapshot = await globalThis.focusloop.getCurrentSession();
    await globalThis.focusloop.proposeStructuralChange({
      sessionId: snapshot!.session.id,
      kind: 'structural-write',
      payload: { op: 'demo' },
      createdBy: 'e2e',
      idempotencyKey: 'e2e-expiry-1',
      ttlMs: 1200,
    });
  });

  const dialog = window.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();

  await window.waitForTimeout(1500);
  await window.getByTestId('proposal-confirm').click();

  await expect(window.getByTestId('proposal-refusal')).toHaveText(
    'This change offer has expired. Ask for it again.',
  );
  // Still on screen with its reason: a refusal the dialog swallowed would be the silent failure.
  await expect(dialog).toBeVisible();

  // Decline closes it and changes nothing — no applied event, no second row in the log.
  await window.getByTestId('proposal-dismiss').click();
  await expect(dialog).toBeHidden();
  await expect(
    window.locator('[data-testid="timeline-row"] strong[title="AGENT_PROPOSAL_EXECUTED"]'),
  ).toHaveCount(0);

  await clickSidebarLink('Focus Session');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * AG8.3: a lifecycle tool is a proposal like any other — refused while the state it was built from
 * has moved, then confirmed and executed into the log. The refusal leg is the point: the screen
 * saying "something changed" is what makes the TOCTOU gate a promise the learner can see rather
 * than a check they only hear about by nothing happening.
 *
 * The state is moved from the main process (dispatchEvent), not by clicking the UI the modal
 * covers: an aria-modal that a test could click through would not be aria-modal.
 */
test('a lifecycle tool waits for confirmation, refuses when the state moves, then runs once', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();

  const propose = (key: string) =>
    window.evaluate(async (id: string) => {
      const snapshot = await globalThis.focusloop.getCurrentSession();
      return globalThis.focusloop.proposeStructuralChange({
        sessionId: snapshot!.session.id,
        kind: 'reversible-write',
        payload: { tool: 'startTask', args: { taskId: 'rbt-t1' } },
        createdBy: 'e2e',
        idempotencyKey: id,
      });
    }, key);

  const first = await propose('e2e-lifecycle-1');
  expect(first.proposal).not.toBeNull();

  const dialog = window.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  // The reversible level weighs differently from the structural one (ADR 0003, §2).
  await expect(window.getByTestId('proposal-level')).toHaveText('Needs a quick confirmation');

  // Move the state under the proposal's feet.
  await window.evaluate(async () => {
    const snapshot = await globalThis.focusloop.getCurrentSession();
    await globalThis.focusloop.dispatchEvent({
      sessionId: snapshot!.session.id,
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 'rbt-t2' },
    });
  });

  await window.getByTestId('proposal-confirm').click();
  await expect(window.getByTestId('proposal-refusal')).toHaveText(
    'Something changed after this change was prepared, so it was not applied. Review the new state and try again.',
  );

  // Decline the stale one: nothing ran, and the dialog is gone.
  await window.getByTestId('proposal-dismiss').click();
  await expect(dialog).toBeHidden();

  // Re-propose against the state as it now is; confirm; the tool runs — once.
  const second = await propose('e2e-lifecycle-2');
  expect(second.proposal).not.toBeNull();
  await expect(dialog).toBeVisible();
  await window.getByTestId('proposal-confirm').click();
  await expect(dialog).toBeHidden();

  // The log lives on the record screen — the same lesson the memory test learned. The zero above
  // was never asserted against a log (dismiss happens before any navigation), so it is the counts
  // below, on the page that has the timeline, that carry the claim.
  await openMoreData(window);

  // Two TASK_STARTED rows — the user's mutation and the tool's effect, different sources, so the
  // timeline keeps them apart — and exactly one applied-change row for the executed proposal.
  await expect(
    window.locator('[data-testid="timeline-row"] strong[title="TASK_STARTED"]'),
  ).toHaveCount(2);
  await expect(
    window.locator('[data-testid="timeline-row"] strong[title="AGENT_PROPOSAL_EXECUTED"]'),
  ).toHaveCount(1);
  await expect(window.locator('.banner--error')).toHaveCount(0);

  await clickSidebarLink('Focus Session');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});

/*
 * AG8.5: the two structural tools, through the full screen. The label is the level's whole point —
 * #226's reversible proposal read "Needs a quick confirmation", this one does not (ADR 0003 §1,
 * presentation driven by the matrix), and the TOCTOU refusal is rendered identically because the
 * envelope does not care which level asked.
 */
test('a structural tool confirms through the full screen and refuses when the state moves', async () => {
  await clickSidebarLink('Home');
  await window.getByTestId('course-card').first().getByTestId('start-session').click();

  const propose = (key: string) =>
    window.evaluate(async (id: string) => {
      const snapshot = await globalThis.focusloop.getCurrentSession();
      return globalThis.focusloop.proposeStructuralChange({
        sessionId: snapshot!.session.id,
        kind: 'structural-write',
        payload: {
          tool: 'reorderSessionPlan',
          args: { order: ['rbt-t5', 'rbt-t4', 'rbt-t3', 'rbt-t2', 'rbt-t1'] },
        },
        createdBy: 'e2e',
        idempotencyKey: id,
      });
    }, key);

  const first = await propose('e2e-reorder-1');
  expect(first.proposal).not.toBeNull();

  const dialog = window.getByTestId('proposal-confirm-dialog');
  await expect(dialog).toBeVisible();
  // The structural label — the other side of the scale from #226's quick confirmation.
  await expect(window.getByTestId('proposal-level')).toHaveText('Needs your confirmation');

  // Move the state under it — from the main process, never through the modal.
  await window.evaluate(async () => {
    const snapshot = await globalThis.focusloop.getCurrentSession();
    await globalThis.focusloop.dispatchEvent({
      sessionId: snapshot!.session.id,
      type: 'TASK_STARTED',
      source: 'user',
      payload: { taskId: 'rbt-t2' },
    });
  });

  await window.getByTestId('proposal-confirm').click();
  await expect(window.getByTestId('proposal-refusal')).toHaveText(
    'Something changed after this change was prepared, so it was not applied. Review the new state and try again.',
  );
  await window.getByTestId('proposal-dismiss').click();
  await expect(dialog).toBeHidden();

  // Re-propose against the state as it is; confirm; the order lands as one event.
  const second = await propose('e2e-reorder-2');
  expect(second.proposal).not.toBeNull();
  await expect(dialog).toBeVisible();
  await window.getByTestId('proposal-confirm').click();
  await expect(dialog).toBeHidden();

  await openMoreData(window);
  await expect(
    window.locator('[data-testid="timeline-row"] strong[title="TASKS_REORDERED"]'),
  ).toHaveCount(1);
  await expect(window.locator('.banner--error')).toHaveCount(0);

  await clickSidebarLink('Focus Session');
  await window.getByTestId('end-session').click();
  await expect(window.getByRole('heading', { name: 'No session running' })).toBeVisible();
});
