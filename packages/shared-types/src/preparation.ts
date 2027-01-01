/** Only this round is shared. History, course data and notification permissions stay on each device. */
export interface Preparation {
  readonly openedAt: number;
  readonly focusedAt: number | null;
  /** Prevent a peer that missed the close from reviving the previous round. */
  readonly previousClose: number;
  readonly closedAt: number | null;
  readonly minutes: PreparationMinutes;
  readonly configuredAt: number;
}
export const PREPARATION_MINUTES = [1, 3, 5, 10, 15] as const;
export type PreparationMinutes = (typeof PREPARATION_MINUTES)[number];
export type PreparationAction = 'open' | 'restart' | 'focus' | 'close' | PreparationMinutes;
export type PreparationCommand = PreparationAction | 'pair' | 'pair-relay' | 'unpair';
export interface PreparationRecord {
  readonly openedAt: number;
  readonly focusedAt: number;
}
export interface PreparationView {
  readonly round: Preparation;
  readonly history: readonly PreparationRecord[];
  readonly link: 'off' | 'waiting' | 'connected' | 'relay' | 'reconnecting' | 'unavailable';
  readonly relayHost?: string;
  readonly relayEnabled?: boolean;
  readonly qr: string | null;
}

export function isPreparationMinutes(value: unknown): value is PreparationMinutes {
  return PREPARATION_MINUTES.some((minutes) => minutes === value);
}

const time = (x: unknown): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && x < 8_639_999_999_000_000;
export function readPreparation(value: unknown): Preparation | null {
  if (!value || typeof value !== 'object') return null;
  const { openedAt, focusedAt, closedAt, minutes, configuredAt, previousClose } =
    value as Preparation;
  if (
    !time(openedAt) ||
    !time(previousClose) ||
    previousClose > openedAt ||
    !time(configuredAt) ||
    !isPreparationMinutes(minutes) ||
    (focusedAt !== null && (!time(focusedAt) || focusedAt < openedAt)) ||
    (closedAt !== null && (!time(closedAt) || closedAt < (focusedAt ?? openedAt)))
  )
    return null;
  return { openedAt, focusedAt, closedAt, minutes, configuredAt, previousClose };
}

export function idlePreparation(): Preparation {
  return {
    openedAt: 0,
    focusedAt: null,
    closedAt: 0,
    minutes: 5,
    configuredAt: 0,
    previousClose: 0,
  };
}

export function startPreparation(now: number): Preparation {
  return {
    openedAt: now,
    focusedAt: null,
    closedAt: null,
    minutes: 5,
    configuredAt: 0,
    previousClose: 0,
  };
}

export function changePreparation(
  round: Preparation,
  action: PreparationAction,
  now: number,
): Preparation {
  if (typeof action === 'number') return { ...round, minutes: action, configuredAt: now };
  if (action === 'open')
    return round.closedAt === null
      ? round
      : {
          ...round,
          openedAt: Math.max(now, round.closedAt + 1),
          focusedAt: null,
          closedAt: null,
          previousClose: round.closedAt,
        };
  if (action === 'restart') {
    const previousClose = round.closedAt ?? Math.max(now, round.focusedAt ?? round.openedAt);
    return {
      ...round,
      openedAt: Math.max(now, previousClose + 1),
      focusedAt: null,
      closedAt: null,
      previousClose,
    };
  }
  if (round.closedAt !== null) return round;
  const at = Math.max(now, round.focusedAt ?? round.openedAt);
  if (action === 'close') return { ...round, closedAt: at };
  return round.focusedAt === null ? { ...round, focusedAt: at } : round;
}

export function preparationDue(round: Preparation): number | null {
  return round.focusedAt === null && round.closedAt === null
    ? round.openedAt + round.minutes * 60_000
    : null;
}

/** Overlapping openings share the earliest start and first focus. A close blocks stale peers on reconnect. */
export function mergePreparation(a: Preparation, b: Preparation): Preparation {
  const [earlier, later] = a.openedAt <= b.openedAt ? [a, b] : [b, a];
  const setting =
    a.configuredAt > b.configuredAt || (a.configuredAt === b.configuredAt && a.minutes < b.minutes)
      ? a
      : b;
  const { minutes, configuredAt } = setting;
  if (
    (earlier.closedAt !== null && earlier.closedAt < later.openedAt) ||
    (later.previousClose > 0 && later.previousClose >= earlier.openedAt)
  ) {
    return { ...later, minutes, configuredAt };
  }
  const closedAt =
    a.closedAt === null
      ? b.closedAt
      : b.closedAt === null
        ? a.closedAt
        : Math.max(a.closedAt, b.closedAt);
  const focus =
    a.focusedAt === null
      ? b.focusedAt
      : b.focusedAt === null
        ? a.focusedAt
        : Math.min(a.focusedAt, b.focusedAt);
  const focusedAt = closedAt !== null && focus !== null && focus > closedAt ? null : focus;
  return {
    openedAt: earlier.openedAt,
    focusedAt,
    closedAt,
    minutes,
    configuredAt,
    previousClose: Math.max(a.previousClose, b.previousClose),
  };
}

export function preparationLog(
  previous: readonly PreparationRecord[],
  round: Preparation,
): readonly PreparationRecord[] {
  const { openedAt, focusedAt } = round;
  if (focusedAt === null) return previous;
  return [
    { openedAt, focusedAt },
    ...previous.filter((r) => r.focusedAt < openedAt || r.openedAt > focusedAt),
  ].slice(0, 20);
}

export function restorePreparation(raw: string | null): Pick<PreparationView, 'round' | 'history'> {
  if (raw) {
    try {
      const { round, history } = JSON.parse(raw);
      const saved = readPreparation(round);
      if (saved && Array.isArray(history)) {
        return {
          round: saved,
          history: history
            .filter((r) => time(r?.openedAt) && time(r?.focusedAt) && r.focusedAt >= r.openedAt)
            .slice(0, 20),
        };
      }
    } catch {
      /* A damaged local record must not prevent a fresh start. */
    }
  }
  return { round: idlePreparation(), history: [] };
}

export const PREPARATION_NOTICE = {
  zh: { title: '该开始了', body: '放下手机，先做第一步。' },
  en: { title: 'Time to start', body: 'Put your phone down and take the first step.' },
};
