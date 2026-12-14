#!/usr/bin/env node
/**
 * Runs the Electron suite with the harness switches a local run needs.
 *
 * `--quiet` keeps the app window off the screen: `pnpm e2e` shows a real window on every launch,
 * which by design takes focus from whatever the developer is doing. That is fine in CI and wrong on
 * a laptop. `FOCUSLOOP_E2E_HIDDEN=1` tells the main process not to show the window (see
 * `apps/desktop/electron/window.ts`); this wrapper sets it without leaning on shell syntax, so the
 * command is the same on macOS, Windows and Linux.
 *
 * `--smoke` selects the fast path defined in `playwright.config.ts`; the two combine. Every other
 * argument is forwarded to Playwright, so `node run-e2e.mjs --quiet --grep "resume"` still works.
 */
import { spawn } from 'node:child_process';

const harnessFlags = new Set(['--quiet', '--smoke']);
const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const smoke = args.includes('--smoke');
const forwarded = args.filter((argument) => !harnessFlags.has(argument));

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const child = spawn(pnpm, ['exec', 'playwright', 'test', ...forwarded], {
  cwd: import.meta.dirname,
  env: {
    ...process.env,
    ...(quiet ? { FOCUSLOOP_E2E_HIDDEN: '1' } : {}),
    ...(smoke ? { FOCUSLOOP_E2E_SMOKE: '1' } : {}),
  },
  stdio: 'inherit',
});

child.on('error', (error) => {
  console.error(`could not start Playwright: ${error.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal !== null) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
