/**
 * Application settings.
 *
 * The store owns these, not the renderer: the interface language and theme have
 * to survive a restart, and they belong with the rest of the learner's local data.
 */

export const SUPPORTED_LOCALES = ['en', 'zh'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function coerceLocale(value: unknown): Locale {
  return isLocale(value) ? value : DEFAULT_LOCALE;
}

/**
 * `system` follows the OS setting; the other two override it.
 *
 * The app does not pick a theme on the learner's behalf by default, so this is
 * stored as the *preference*, not as the resolved light/dark value.
 */
export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;

export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const DEFAULT_THEME: ThemePreference = 'system';

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value);
}

export function coerceTheme(value: unknown): ThemePreference {
  return isThemePreference(value) ? value : DEFAULT_THEME;
}

/**
 * How a time of day is written.
 *
 * `24h` is `13:05`, `12h` is `1:05 PM`. A *duration* is never affected: `1:05` on the focus timer is
 * minutes and seconds and reads the same in both. This is a display preference for timestamps, stored
 * rather than derived from the locale because English is written both ways.
 */
export const CLOCK_FORMATS = ['24h', '12h'] as const;

export type ClockFormat = (typeof CLOCK_FORMATS)[number];

export const DEFAULT_CLOCK_FORMAT: ClockFormat = '24h';

export function isClockFormat(value: unknown): value is ClockFormat {
  return typeof value === 'string' && (CLOCK_FORMATS as readonly string[]).includes(value);
}

export function coerceClockFormat(value: unknown): ClockFormat {
  return isClockFormat(value) ? value : DEFAULT_CLOCK_FORMAT;
}

/**
 * How FocusLoop occupies the learner's machine while it runs.
 *
 * `window` is the ordinary desktop app: the window is the surface, and closing it is the end of the
 * run. `tray` is the companion — the window is a tool the learner opens when they want it, and the
 * app keeps watching while it is closed: the engine, the idle sensor and the tick keep running
 * behind a tray icon, and a resume notification can reach the learner without one.
 *
/**
 * Stored as a preference rather than a window state, so a stored `tray` never hides or shows
 * anything on its own after a restart — the window is born visible either way, and the mode says
 * what *closing* it means.
 *
 * Window mode is the default. Tray mode is opt-in.
 */
export const PRESENCE_MODES = ['window', 'tray'] as const;

export type PresenceMode = (typeof PRESENCE_MODES)[number];

export const DEFAULT_PRESENCE_MODE: PresenceMode = 'window';

export function isPresenceShortcut(value: unknown): value is string {
  return (
    value === '' || value === 'CommandOrControl+Shift+F' || value === 'CommandOrControl+Shift+Y'
  );
}

export function isPresenceMode(value: unknown): value is PresenceMode {
  return typeof value === 'string' && (PRESENCE_MODES as readonly string[]).includes(value);
}

export function coercePresenceMode(value: unknown): PresenceMode {
  return isPresenceMode(value) ? value : DEFAULT_PRESENCE_MODE;
}

export interface AppSettings {
  readonly locale: Locale;
  readonly theme: ThemePreference;
  /** `24h` writes `13:05`, `12h` writes `1:05 PM`; see `ClockFormat`. */
  readonly clockFormat: ClockFormat;
  /**
   * Whether a course shows the text it was generated from.
   *
   * The material is the learner's own upload, and not everyone wants it in front of them: one
   * learner reads the concepts and the tasks, another wants the whole section. Which of those is
   * wanted is not this module's decision, so it is stored rather than assumed.
   */
  readonly showMaterialText: boolean;
  /**
   * Whether a generated ambient sound plays while a session runs (#57).
   *
   * A preference, not a playback state: the layer still needs a running session, so a stored `true`
   * never makes sound begin on its own after a restart.
   */
  readonly ambientSound: boolean;
  /** Whether the daily reminder fires. Off is the default and the honest one. */
  readonly reminderEnabled: boolean;
  /** `HH:MM`, 24-hour. The time the daily reminder fires when it is enabled. */
  readonly reminderTime: string;
  /**
   * What closing the window means while a session runs; see `PresenceMode`.
   *
   * A companion preference, decided by the learner rather than for them: some study inside this
   * window and want it gone when it is gone, and some study beside it and want the watching to
   * outlast the window.
   */
  readonly presenceMode: PresenceMode;
  readonly presenceShortcut?: string;
  readonly presenceMuted?: boolean;
  /** Whether the first-run questionnaire has been answered, so it is shown once. */
  readonly onboarded: boolean;
}

export const DEFAULT_SHOW_MATERIAL_TEXT = true;

export function coerceShowMaterialText(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  // `app_meta` stores strings, so the persisted form is the word rather than the primitive.
  if (value === 'true') return true;
  if (value === 'false') return false;
  return DEFAULT_SHOW_MATERIAL_TEXT;
}

export const DEFAULT_AMBIENT_SOUND = false;

export function coerceAmbientSound(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  // Stored as the word, like the preference above: `app_meta` holds strings.
  if (value === 'true') return true;
  if (value === 'false') return false;
  return DEFAULT_AMBIENT_SOUND;
}

/**
 * The daily study reminder, off until the learner asks for it.
 *
 * A reminder to *start* — not to keep going: the resume card and the focus clock own the inside of a
 * session, and a notification that arrives while the learner is working is the interruption this
 * product exists to remove.
 */
export const DEFAULT_REMINDER_ENABLED = false;
export const DEFAULT_REMINDER_TIME = '09:00';

/** `app_meta` stores strings, so a boolean preference is the word. Shared by the two below. */
function coerceStoredBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

export function coerceReminderEnabled(value: unknown): boolean {
  return coerceStoredBoolean(value, DEFAULT_REMINDER_ENABLED);
}

/** `HH:MM`, 24-hour, so the stored value means one thing regardless of the clock preference. */
export function isReminderTime(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function coerceReminderTime(value: unknown): string {
  return isReminderTime(value) ? value : DEFAULT_REMINDER_TIME;
}

/** Whether a first-run questionnaire has been completed, so it is offered once and not as a nag. */
export const DEFAULT_ONBOARDED = false;

export function coerceOnboarded(value: unknown): boolean {
  return coerceStoredBoolean(value, DEFAULT_ONBOARDED);
}
