# Testing

## Commands

```bash
pnpm test                                       # every unit test in the workspace
pnpm typecheck                                  # production sources AND every project's specs
pnpm verify:spec-types                          # pin spec coverage and reject virtual type faults
pnpm --filter @focusloop/learning-state test    # one package
pnpm e2e                                        # every product assertion, in the real app
pnpm e2e:smoke                                  # the smoke set (use while iterating)
pnpm e2e:quiet                                  # every non-window assertion, window hidden
pnpm e2e:quiet:smoke                            # fast path, window hidden
pnpm verify:scaffolding                         # no scaffolding, debug leftovers or bare TODOs
pnpm verify:workflows                           # pinned actions, stated permissions, timeouts
pnpm verify:docs                                # the commands, packages and links the docs cite
pnpm verify:tokens                              # one palette, and the native window background
```

For UI work there is a capture helper that drives the real app through the golden path and writes a
PNG per screen to `demo-ui-review/` **beside** the repository — screenshots are a review aid, not
source, so they are not committed:

```bash
pnpm --filter @focusloop/desktop run build
node apps/desktop-e2e/capture-ui.mjs
```

It is a review aid, not a test: nothing asserts on the images.

`pnpm test` is the fast loop and must stay under a few seconds per package. It deliberately does
**not** run Playwright: `apps/desktop-e2e` has only an `e2e` target, so the E2E suite cannot be
pulled into the unit run by accident. `pnpm e2e` is the slow loop — it builds the desktop app as a
dependency, launches Electron and drives the real UI.

### Running less of it, without watching it

The suite is the complete product assertion, and that is what CI runs. It is not what every local
change needs. The smoke set in `playwright.config.ts` covers one journey per surface (first run,
home, a session, settings, the companion window); `pnpm e2e:smoke` runs only those. It is the loop
to use while working, with `pnpm e2e` before a push.

`pnpm e2e:quiet` runs the same suite with the window hidden: nothing appears in the Dock, the
taskbar or Alt-Tab, and focus stays wherever the developer left it. That is what makes it safe to
start in the background. The three specs that read OS-level window state — `presence`,
`distraction-sensor` and `window-bounds` — need a window that was actually shown, so the quiet
runner skips them; the full `pnpm e2e` still covers them. `pnpm e2e:quiet:smoke` combines both
choices.

The hidden mode is the harness setting `FOCUSLOOP_E2E_HIDDEN=1`, read by
`apps/desktop/electron/window.ts`, the same shape as `FOCUSLOOP_DISTRACTION_SENSOR`. The smoke set
is `FOCUSLOOP_E2E_SMOKE=1`, read by the Playwright config. `run-e2e.mjs` sets whichever ones the
flags ask for, so the commands are identical on every platform; production never sets either.

## Test files are typechecked, not just executed

Vitest transforms TypeScript but does not reject type errors. `pnpm typecheck` is the separate
compiler gate: library packages, Electron-main tests and extension tests use a no-emit
`tsconfig.spec.json` that overrides the production config's spec exclusions. The existing desktop
renderer and Playwright typechecks already include their specs and remain in place. Production
build configs are unchanged; test programs never emit declarations or JavaScript into `dist/`.

`pnpm verify:spec-types` checks every project's actual typecheck scripts and their resolved root
files. It then injects a virtual `number = 'not a number'` fault into **every** spec each compiler
environment compiles and requires one assignment diagnostic per file, so a suppression inside any
single spec cannot hide the rest. It never writes faults to disk and does not replace normal
`pnpm typecheck`. CI runs both gates on every quality platform, so dropping spec coverage cannot
silently turn a green compiler run into a false promise.

The invariant reads each project's own `typecheck` script, and it assumes the root `pnpm typecheck`
still runs every project's target. Narrowing that root script — adding an `--exclude`, or moving a
project off `nx:run-script` — is outside what it can see.

Intentionally malformed runtime fixtures should be clearly marked at the input boundary, rather
than weakening shared contracts or suppressing an entire test file's checks. Type-level assertions
and `@ts-expect-error` cases now have an actual compiler checking them.

## Hermetic launch

Every Electron process the suite and its helper scripts start (`golden-path.spec.ts`,
`focus-notice.spec.ts`, `bridge-surface.spec.ts`, `home.spec.ts`, `window-bounds.spec.ts`,
`capture-ui.mjs`, `monitor-ui.mjs`, `probe-material.mjs`) builds its child environment with
`hermeticEnv()` in
`apps/desktop-e2e/hermetic-env.mjs`: `process.env` passes through so PATH and DISPLAY survive, and
provider credentials are deleted. Without that, a developer machine that exports
`FOCUSLOOP_DEEPSEEK_API_KEY` would run the golden path against the real provider — spending the key on
tests and making the offline claim untestable where it matters. CI is inert only because the secret is
absent there, by accident rather than by design.

The first e2e test asserts the run-mode indicator reports the mock provider in offline mode, so a
credential that leaks back into the launch env fails the suite instead of quietly invalidating the
claim. Future provider credentials join the `PROVIDER_CREDENTIALS` list in that one module; that is
the only place the suite decides what a child process may not see.

Nothing in the suite reaches a network provider. The DeepSeek adapter is tested against an injected
`fetch` (see "What is intentionally not tested"), and production only constructs it when a key is
present — which `hermeticEnv()` guarantees it is not.

## The pyramid, and why it is shaped this way

```text
        ▲  E2E (Playwright)
       ╱ ╲   the product, launched and clicked
      ╱   ╲
     ╱     ╲  Integration (agent-core)
    ╱       ╲ the golden path with a real database, in memory
   ╱         ╲
  ╱___________╲ Unit (domain packages)
                the rules, with no IO at all
```

Counts are deliberately absent from this document. `pnpm test` prints its own totals, and a number
quoted in prose is a promise nobody renews: ten tests added to `apps/desktop` in one afternoon were
enough to make three of them wrong. What matters is _where_ a behaviour is proven, not how many
assertions it took.

Almost everything is a unit test, because almost everything is a pure function. The E2E layer only
has to prove that the pieces are wired together — it does not re-prove the rules.

## Local runs vs CI

`pnpm e2e` builds the desktop app, launches Electron, and runs every product assertion on a
developer machine. It is **not** blocked before it can start: an earlier note claiming Electron
rejected Playwright's `--remote-debugging-port=0` was wrong (measured; see #107 and
`docs/wiki/implementation-progress.md`).

CI's `golden path` job runs the same suite on Windows and macOS. When a local run disagrees with
CI, treat the local failure as real until proven otherwise — a green check that disagrees with a
developer's machine trains people to ignore both.

Two machine-sensitive spots are handled in the suite itself rather than by widening timeouts:

- **Import form hydration.** An unbound `<button>` is enabled by default, so a test can pass
  `toBeEnabled` and `fill` before Angular has attached `(input)`. The import test waits for the
  field's initial value and the button label first (the precondition the flow always assumed).
- **Teardown.** `afterAll` closes the app and removes the profile best-effort, so one failing test
  reports one failure — not a second `rmSync` error on top of it.

If a local failure persists after those, reproduce with `trace: 'retain-on-failure'` (already on)
and read `test-results/*/error-context.md` before changing the product.

## Conventions

- Test files live next to the code as `*.spec.ts`.
- Test names describe behaviour, not implementation: `it('moves to INTERRUPTED when the learner
returns after the threshold')`, not `it('tests reduceState')`.
- Fixtures live in `fixtures.ts` and are excluded from the build output.
- A regression test names the bug it prevents.

## What is intentionally not tested

- Angular component rendering. The renderer holds no decisions; the E2E test covers the wiring that
  matters.
- Electron's own behaviour.
- Anything requiring the network. The DeepSeek adapter is tested against an injected `fetch`, so its
  status mapping, timeout, and key handling are proven without a single real request. The e2e suite
  never has a key to use: see "Hermetic launch".
