# Companion presence (#tray)

## The problem, as the code stated it

Every surface that could reach the learner assumed a visible, focused window:

| Contact moment          | Where                                                                                 | What it forced                                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Launch                  | `electron/window.ts` — the only `show()` there is, on `ready-to-show`                 | The window is on screen because the app started, not because the learner asked                                                     |
| Session start           | `home.page.ts` → `focus.page.ts`                                                      | Two in-window clicks; nothing outside the window can start anything                                                                |
| The interruption's news | `app.component.ts` / `focus-notice.component.ts`                                      | The Resume Card is HTML inside the one window; a card born while nobody is looking waits inside a window that is not on any screen |
| Leaving the app         | `electron/main.ts` — `window-all-closed` disposes the service, the ticker and the IPC | Closing the window ends the run, so the window has to stay                                                                         |

A learner who studies _beside_ the app — in a browser tab the extension watches, or on paper — is
then asked to keep a window they are not reading in the foreground, which is asking for the app to
be the distraction it exists to remove.

The detection side never had this problem. The system idle sensor samples `powerMonitor`, the
extension reports over the socket, and time-based escalation runs on the main-process tick: none of
them needs the window. Only the _surfaces_ did.

## The decision

One preference, `presenceMode`, with two values:

- **`window`** (the default, unchanged): the window is the whole surface, and closing it ends the
  run.
- **`tray`**: closing the window hides it. The engine, the sensors and the tick keep running; a tray
  icon holds "show" and "quit" (the quit that the window's close button used to be); a resume card
  that appears while no window is visible knocks through a system notification, and one click raises
  the window with the card mounted and waiting.

Three things are deliberately **not** new: the card's lifecycle (`ensureResumeArtifacts` builds it
exactly as before, and `shownAt` is still the latency clock's zero), the interruption engine, and the
insights replay. The mode changes _where the learner hears about a resume_, not what a resume is.

The notification is quiet by construction: one knock per checkpoint, never while a visible window
is already showing the card, and `Notification.isSupported()` is asked before anyone is counted. The
copy lives in `packages/shared-types/src/presence.ts` beside `REMINDER_COPY`, because the main
process says it and one source keeps the sentence the same wherever it is drawn.

## The measurement

The one fact the event log cannot answer is how visible the app itself was. `TAB_LEFT` measures
absence _from a focused window_, and a companion session produces none at all — a ratio derived
from events would call a fully-hidden window "100% foreground". So the ratio is observed directly:
the main process samples `isFocused()` on the same tick the engine already runs on, accumulates it
per session, and writes one JSON record per session to `app_meta` under `presence:<sessionId>`.

The records are an instrument, not a dashboard aggregate: the engine never reads them, the insights
replay never sees them, and they are deleted with the learner's data like everything else. The
renderer can read them — and the two notification counters, `shown` and `clicked` — through the
`getPresenceLog` IPC channel, which is how the experiment (and any future readout surface) reads
them.

## The experiment

The question the mode exists to answer: **does the companion run without the window, and does the
notification actually bring the learner back?**

- **Foreground ratio** — `focusedMs / observedMs` per session, from the presence log. The e2e run
  pins the shape (`apps/desktop-e2e/tests/presence.spec.ts`): a hidden-window session must end with
  `focusedMs < observedMs`.
- **Resume latency** — already measured (`resume_cards.resume_latency_ms`, on the dashboard). The
  companion's latency clock starts at the same `shownAt`; what changes is the doorbell.
- **Re-engagement** — already measured (`reengaged` / `progressed` / `stalledAgain`, on the
  dashboard, replayed from events).
- **Notification action rate** — `clicked / shown` per launch, from the presence log.

Dogfooding it: run real study sessions twice — once in `window`, once in `tray` — with the same
material and roughly the same session length, then compare the dashboard's latency and
re-engagement with the presence log's ratios. `tray` wins if foreground ratio falls without
latency or re-engagement getting worse; the notification's own verdict is the click rate.

## What is deliberately not decided here

Preference, not evidence — left for the learner or a later change:

- Whether the tray icon carries session state (a tinted icon, a badge) rather than the plain app
  icon. The menu labels are the only state text today.
- The notification's tone and intensity (one knock per interruption is the current ceiling; the
  copy is deliberately calm).
- Windows toast inline actions (`Notification` supports `actions` there); the current notification
  is click-to-open on every platform.
- A menu-bar accessory build (`LSUIElement`, no Dock icon) — a packaging change, only worth making
  if the tray experiment wins first.
- Where the readout lives in the UI (`getPresenceLog` is reachable from the renderer; no screen
  shows it yet).

## Verification

- `electron/presence.spec.ts` — the controller against Electron doubles: tray follows the stored
  mode; a close is a hide in `tray` and a close in `window`; the quit path still closes; one knock
  per checkpoint; no knock while a window is visible; a click counts and raises the window;
  teardown.
- `electron/presence-sampler.spec.ts` — accumulation, the session-switch interval credit, the
  baseline rule, flush-on-end and flush-on-dispose.
- `electron/event-router.spec.ts` — the outside observer is told after the windows, and a throwing
  observer is reported, never propagated.
- `apps/desktop-e2e/tests/presence.spec.ts` — the real app: closing hides and the run carries on
  (card offered, notification counted, ratio measured, resume answered with a recorded latency);
  closing is still the end in `window` mode; a visible window answers the card itself so the
  notification stays quiet.

## Known neighbours, unchanged

- The macOS `window-all-closed`/`activate` gap (disposal on last-window close, then an `activate`
  that recreates only the window) predates this change and is unchanged; in `tray` mode it is
  unreachable from a user close, because closing no longer closes.
- `settings-polish.spec.ts`'s no-overflow boundary is now reached by scrolling to the panel's end
  rather than by growing the viewport — the General tab outgrew the dialog's height cap when it
  gained the presence row, so no viewport can make the panel overflow-free any more.

This document records implementation decisions, not a claim that the issue or PR is merged.
