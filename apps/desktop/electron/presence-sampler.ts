import type { PresenceRecord } from '@focusloop/shared-types';
import { presenceRecordKey } from '@focusloop/shared-types';

/**
 * The foreground sampler, and why it samples instead of deriving.
 *
 * The event log already knows absence — `TAB_LEFT` to `TAB_RETURNED` is a measured gap — but it
 * only knows absence *from a window that was focused*, and the companion mode is exactly the one
 * where it never is: a session run beside the app produces no `TAB_LEFT` at all, so a foreground
 * ratio derived from events would call a fully-hidden window "100% foreground" and the experiment
 * would measure its own blind spot. So the ratio is observed directly: on the same tick the
 * interruption engine already runs on, the main process asks whether a window is focused, and
 * accumulates the answer against the session.
 *
 * The records are an instrument, not a dashboard: they are written to `app_meta` under the
 * presence prefix, the engine never reads them, the insights replay never sees them, and they
 * die with the learner's data like everything else.
 */

/** What the sampler needs of the store. `FocusLoopStore` satisfies this structurally. */
export interface PresenceSampleStore {
  clearPresenceRecords(): void;
  setMeta(key: string, value: string): void;
}

export interface PresenceSamplerOptions {
  /** Where a finished record is written; the store's own `app_meta` table. */
  readonly store: PresenceSampleStore;
  /** The main-process clock, as ISO strings, matching the engine's own. */
  readonly now: () => string;
}

export interface PresenceSampler {
  /** Called from the ticker. Cheap: reads one boolean and usually accumulates one interval. */
  sample(sessionId: string | null, windowFocused: boolean): void;
  /** Every record, flushed and live, newest last. Nothing is re-read from the store. */
  log(): readonly PresenceRecord[];
  /** Writes the running record out. Called on dispose, so a quit does not lose the last session. */
  clear(): void;
  dispose(): void;
}

/** One session's accumulation while it is still being observed. */
interface OpenRecord {
  readonly sessionId: string;
  observedMs: number;
  focusedMs: number;
  lastAtMs: number;
}

export function createPresenceSampler(options: PresenceSamplerOptions): PresenceSampler {
  let open: OpenRecord | null = null;
  let disposed = false;
  const flushed: PresenceRecord[] = [];

  const asRecord = (record: OpenRecord, endedAt: string | null): PresenceRecord => ({
    sessionId: record.sessionId,
    observedMs: record.observedMs,
    focusedMs: record.focusedMs,
    focusedRatio: record.observedMs === 0 ? 0 : record.focusedMs / record.observedMs,
    endedAt,
  });

  const write = (record: PresenceRecord): void => {
    try {
      options.store.setMeta(presenceRecordKey(record.sessionId), JSON.stringify(record));
    } catch (error) {
      /*
       * Reported, never thrown: this runs from the ticker and from teardown, and a measurement
       * that could not be written is not a reason to put a dialog over the learner's work — the
       * session it was measuring is worth more than the note about it.
       */
      console.warn('FocusLoop could not save its presence record:', error);
    }
  };

  const closeOpen = (endedAtMs: number): void => {
    if (open === null) return;
    const record = open;
    open = null;
    const finished = asRecord(record, new Date(endedAtMs).toISOString());
    flushed.push(finished);
    write(finished);
  };

  return {
    sample: (sessionId, windowFocused) => {
      if (disposed) return;
      const atMs = Date.parse(options.now());
      if (open === null) {
        if (sessionId === null) return;
        /*
         * The first sample is the baseline, not a measurement: how long the session had been
         * running before observation began is not something this tick can know, and guessing one
         * tick of it would call a 5-second coincidence data. Elapsed time counts from the next
         * sample, which is one tick later.
         */
        open = { sessionId, observedMs: 0, focusedMs: 0, lastAtMs: atMs };
        return;
      }
      if (open.sessionId !== sessionId) {
        /*
         * The interval since the last sample belongs to the session it was measured under, even
         * when what ended it was another session starting: crediting it here is what makes the
         * record honest to the moment, and dropping it would quietly shorten every session by up
         * to one tick.
         */
        const elapsedMs = Math.max(0, atMs - open.lastAtMs);
        open.observedMs += elapsedMs;
        if (windowFocused) open.focusedMs += elapsedMs;
        closeOpen(atMs);
        if (sessionId !== null) open = { sessionId, observedMs: 0, focusedMs: 0, lastAtMs: atMs };
        return;
      }
      const elapsedMs = Math.max(0, atMs - open.lastAtMs);
      open.observedMs += elapsedMs;
      if (windowFocused) open.focusedMs += elapsedMs;
      open.lastAtMs = atMs;
    },

    log: () => {
      const live = open === null ? [] : [asRecord(open, null)];
      return [...flushed, ...live];
    },

    clear: () => {
      options.store.clearPresenceRecords();
      open = null;
      flushed.length = 0;
    },

    dispose: () => {
      if (disposed) return;
      disposed = true;
      closeOpen(Date.parse(options.now()));
    },
  };
}
