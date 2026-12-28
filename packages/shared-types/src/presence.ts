import { DEFAULT_LOCALE, type Locale } from './settings';
import type { LearningState } from './state';

/**
 * The ambient surfaces' own sentences, held here rather than in the renderer's dictionary because
 * the **main** process says them, from behind a window the learner may never have opened. The
 * reminder copy is the precedent: one source, so the notification reads the same wherever the
 * sentence is drawn.
 *
 * These are plain strings rather than message descriptors on purpose. The domain never produces
 * prose, and it does not start here: the resume card the renderer shows is built from
 * `LocalizedMessage`s, but the notification is not the card — it is the knock on the door that says
 * the card exists, and that sentence is the surface's own, like the reminder's.
 */
export const RESUME_NOTICE_COPY: Record<Locale, { readonly title: string; readonly body: string }> =
  {
    en: {
      title: 'Ready to pick it back up?',
      body: 'Your place is kept. Click to see where you left off.',
    },
    zh: {
      title: '要回到刚才的位置吗？',
      body: '位置已经记下了。点按即可看到你停在哪里。',
    },
  };

/** The tray's own labels, bilingual for the same reason as the notification copy. */
export const TRAY_COPY: Record<
  Locale,
  {
    readonly show: string;
    readonly quit: string;
    readonly tooltip: string;
    /** The state line the menu opens with, so the icon is not the only place a state lives. */
    readonly states: Record<LearningState, string>;
    /** The Windows toast's inline button, when the platform supports actions. */
    readonly open: string;
  }
> = {
  en: {
    show: 'Show FocusLoop',
    quit: 'Quit FocusLoop',
    tooltip: 'FocusLoop is still watching',
    open: 'Pick it back up',
    states: {
      READY: 'Ready',
      INITIATION_FRICTION: 'Not started yet',
      FOCUSED: 'Focused',
      CONFUSED: 'Stuck',
      OVERLOADED: 'Overloaded',
      DISTRACTED: 'Away',
      INTERRUPTED: 'Interrupted',
      RESUMING: 'Resuming',
    },
  },
  zh: {
    show: '打开 FocusLoop',
    quit: '退出 FocusLoop',
    tooltip: 'FocusLoop 仍在记录',
    open: '回到原位',
    states: {
      READY: '就绪',
      INITIATION_FRICTION: '还没开始',
      FOCUSED: '专注中',
      CONFUSED: '卡住了',
      OVERLOADED: '超负荷',
      DISTRACTED: '离开了',
      INTERRUPTED: '被打断',
      RESUMING: '正在回来',
    },
  },
};

/**
 * The one global shortcut the app registers.
 *
 * Electron's own accelerator vocabulary, so the main process registers exactly what the settings
 * hint shows. `CommandOrControl` is the platform's modifier, which is what a learner expects on
 * each OS rather than the same physical key everywhere.
 */
export const PRESENCE_SHORTCUT = 'CommandOrControl+Shift+F';

/**
 * How the shortcut is written for a learner, which is not how Electron spells it.
 *
 * The settings panel draws keycaps from this list because `CommandOrControl+Shift+F` is an
 * instruction for a programmer, and the point of the hint is that a learner can read it.
 */
export function presenceShortcutKeys(platform: string): readonly string[] {
  return platform === 'darwin' ? ['⌘', '⇧', 'F'] : ['Ctrl', '+', 'Shift', '+', 'F'];
}

/** The same, as one string: the tray menu's accelerator label and the settings hint. */
export function presenceShortcutLabel(platform: string): string {
  return presenceShortcutKeys(platform).join('');
}

/**
 * One session's presence measurements.
 *
 * Sampled by the main process on its own tick — the same five-second heartbeat the interruption
 * engine runs on — because the one fact the event log cannot answer is how visible the app itself
 * was: a session the learner runs beside, with the window closed the whole time, produces no
 * `TAB_LEFT` at all, so foreground time is *observed*, not derived from events.
 *
 * An experiment's instrument, not a dashboard aggregate: nothing here feeds the insights
 * replay, and the records are disposable with the data.
 */
export interface PresenceRecord {
  readonly sessionId: string;
  /** Sampled time the session was active, in ms — the denominator. */
  readonly observedMs: number;
  /** Sampled time a window of this app was focused during the session, in ms. */
  readonly focusedMs: number;
  /** `focusedMs / observedMs`, or 0 when nothing was observed. */
  readonly focusedRatio: number;
  /** When accumulation for this record stopped; null while the session is still running. */
  readonly endedAt: string | null;
}

/**
 * Everything the presence experiment reads back: the per-session foreground ratios, and the two
 * counters the resume notification keeps.
 *
 * Counters are per-launch (since the app started), and the ratio records are per-session; between
 * them they answer the question the mode exists for — whether the companion runs without the
 * window, and whether the notification actually brings the learner back.
 */
export interface PresenceLog {
  /** Newest last, the running session included. */
  readonly sessions: readonly PresenceRecord[];
  /** Resume notifications shown since launch. */
  readonly shown: number;
  /** Resume notifications the learner clicked since launch. */
  readonly clicked: number;
  /**
   * Whether the global shortcut is actually registered.
   *
   * Reported rather than assumed: another application can already own the combination, and a hint
   * that promises a key nothing answers is the kind of quiet lie this app avoids everywhere else.
   */
  readonly shortcutRegistered: boolean;
}

/** The empty log, for callers with no presence machinery running. */
export function emptyPresenceLog(): PresenceLog {
  return { sessions: [], shown: 0, clicked: 0, shortcutRegistered: false };
}

/**
 * The `app_meta` key one flushed record lives under.
 *
 * Scoped by a prefix rather than a table of their own because these rows are an instrument: the
 * engine never reads them, the dashboard never replays them, and deleting them is nothing more
 * than deleting the data.
 */
export function presenceRecordKey(sessionId: string): string {
  return `presence:${sessionId}`;
}

/**
 * The notification copy for a locale, or the app's default.
 *
 * Kept explicit so a future locale that forgets the bundle still shows a notification rather than
 * crashing on `undefined.title`.
 */
export function resumeNoticeCopy(locale: Locale): {
  readonly title: string;
  readonly body: string;
} {
  return RESUME_NOTICE_COPY[locale] ?? RESUME_NOTICE_COPY[DEFAULT_LOCALE];
}

/**
 * The tray labels for a locale, or the app's default; same reasoning as the copy above.
 */
export function trayCopy(locale: Locale): (typeof TRAY_COPY)[Locale] {
  return TRAY_COPY[locale] ?? TRAY_COPY[DEFAULT_LOCALE];
}
