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

- **`tray`** (opt-in): closing the window hides it. The engine, the sensors and the tick keep
  running; a tray icon holds "show" and "quit" (the quit that the window's close button used to be);
  a resume card that appears while no window is visible knocks through a system notification, and
  one click raises the window with the card mounted and waiting.
- **`window`** (default): the window is the whole surface, and closing it ends the run — the behaviour before
  this change, kept because some learners study inside the window and want a close to mean it.

Fresh and upgraded profiles without a preference keep the normal close behavior. Choose background
operation in General settings. If the tray is unavailable, closing the window follows normal window
behavior even if a shortcut was configured. Quit always exits.

### What the tray shows

The icon stays the application's own image — a template image, so macOS keeps its light/dark
treatment. Status rides on the three surfaces an OS gives a background app, in the order a learner
meets them:

- **beside the icon** (macOS `setTitle`): the minutes the session has been running, e.g. `7m`.
  Empty when nothing is running.
- **the tooltip**: `Focused · 7m` — the state's own name plus the same count. This is the only
  status surface Windows and Linux have, so it carries the whole sentence there.
- **the menu's first line**: the same text, disabled, above _Show_ (with its shortcut as a sublabel)
  and _Quit_.

The state names are the engine's eight, translated in `TRAY_COPY`: Ready, Not started yet, Focused,
Stuck, Overloaded, Away, Interrupted, Resuming. The menu is rebuilt only when that line changes, so
the five-second tick does not tear down a native menu.

A coloured badge composited onto the icon was considered and rejected: on macOS it fights the
system's menu-bar treatment, and on every platform it reads as a third-party status light rather
than as this app. The measurement it would carry is the minute count, and text carries it better.

### The shortcut

The global shortcut is off by default. Choose Ctrl/Cmd+Shift+F or Ctrl/Cmd+Shift+Y in settings.
Changing or disabling the shortcut releases the previous registration. It raises the window;
answering the card stays the learner's click, which
is the same rule the second-launch handler already follows. Registration can fail because another
application owns the combination, so the outcome is _reported_ (`PresenceLog.shortcutRegistered`,
and the readout panel says which of the two happened) rather than assumed.

Three things are deliberately **not** new: the card's lifecycle (`ensureResumeArtifacts` builds it
exactly as before, and `shownAt` is still the latency clock's zero), the interruption engine, and the
insights replay. The mode changes _where the learner hears about a resume_, not what a resume is.

Notifications can be muted. Their generic copy omits course and task details even on the lock
screen. Follow-up work includes scheduled quiet hours and rate limits across distinct checkpoints.
There is at most one notification per checkpoint, never while a visible window
is already showing the card, and `Notification.isSupported()` is asked before anyone is counted. On
Windows the toast carries one inline button (`Pick it back up`), which opens the window the card is
mounted in; it does not accept the resume, because accepting is a decision made after reading. The
other platforms' notifications are a plain click. The
copy lives in `packages/shared-types/src/presence.ts` beside `REMINDER_COPY`, because the main
process says it and one source keeps the sentence the same wherever it is drawn.

## The measurement

Window foreground share measures FocusLoop window focus only. A learner reading elsewhere can
have a low ratio while studying continuously. Records stay local until cleared. Use the clear
action in More data to remove the recorded history and reset the counters. New samples can accrue
after clearing during an active session.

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

All four are readable in the app: **More data → Background watch** (`more.page.ts`), which shows the
measured session count, the newest session's foreground share, the notification counters, and
whether the shortcut is actually registered. The panel is a snapshot read when it opens; `window` and
`tray` sessions are not averaged together, because the average of two arrangements is a number about
neither.

Dogfooding it: run real study sessions twice — once in `window`, once in `tray` — with the same
material and roughly the same session length, then compare the dashboard's latency and
re-engagement with the presence log's ratios. `tray` wins if foreground ratio falls without
latency or re-engagement getting worse; the notification's own verdict is the click rate.

## What is deliberately not decided here

Preference, not evidence — left for the learner or a later change:

- A menu-bar accessory build (`LSUIElement`, no Dock icon) — a packaging change, only worth making
  if the tray experiment wins first.
- Whether the window should also be raised when a session starts from elsewhere (there is no such
  path today: a session still begins with two clicks in the window).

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
  notification stays quiet; the readout panel reports the measurement and the shortcut is
  registered _with the OS_ (`globalShortcut.isRegistered`), not merely believed to be.
- This spec, `distraction-sensor` and `window-bounds` read OS-level window state, so a run that
  keeps the window off the screen has to skip them; the full `pnpm e2e` run covers them.

## Window lifecycle and settings

- On macOS, closing the last window in window mode leaves the app available for activation.
  The service, ticker and IPC handlers are disposed on quit so a reopened window can use them.
- `settings-polish.spec.ts`'s no-overflow boundary is now reached by scrolling to the panel's end
  rather than by growing the viewport — the General tab outgrew the dialog's height cap when it
  gained the presence row, so no viewport can make the panel overflow-free any more.

This document records implementation decisions, not a claim that the issue or PR is merged.
