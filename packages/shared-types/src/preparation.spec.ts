import { describe, expect, it } from 'vitest';
import {
  changePreparation,
  idlePreparation,
  mergePreparation,
  preparationDue,
  preparationLog,
  readPreparation,
  restorePreparation,
  startPreparation,
} from './preparation';

describe('time before focus', () => {
  const first = startPreparation(1000);
  const later = startPreparation(61_000);
  it('keeps the original deadline after switching apps or restoring', () => {
    expect(readPreparation(JSON.parse(JSON.stringify(first)))).toEqual(first);
    expect(preparationDue(first)).toBe(301_000);
    expect(changePreparation(first, 'open', 180_000)).toBe(first);
    expect(preparationDue(changePreparation(first, 1, 179_000))).toBe(61_000);
    expect(readPreparation({ ...first, minutes: -1 })).toBeNull();
  });
  it('joins two independent openings and shares a change to the reminder', () => {
    const other = changePreparation(later, 3, 70_000);
    expect(mergePreparation(first, other)).toEqual({ ...first, minutes: 3, configuredAt: 70_000 });
    expect(mergePreparation(other, first)).toEqual(mergePreparation(first, other));
  });
  it('ends on the first focus action, in either order, even after disconnection', () => {
    const focused = changePreparation(later, 'focus', 90_000);
    const done = mergePreparation(first, focused);
    expect(mergePreparation(focused, first)).toEqual(done);
    expect(done).toMatchObject({ openedAt: 1000, focusedAt: 90_000 });
    expect(preparationDue(done)).toBeNull();
    expect(mergePreparation(done, startPreparation(120_000))).toEqual(done);
    expect(changePreparation(done, 'open', 130_000)).toBe(done);
    const log = preparationLog(preparationLog([], focused), done);
    expect(log).toEqual([{ openedAt: 1000, focusedAt: 90_000 }]);
    const ended = changePreparation(done, 'close', 135_000);
    expect(mergePreparation(first, ended)).toEqual(ended);
    expect(mergePreparation(ended, startPreparation(150_000)).openedAt).toBe(150_000);
  });
  it('does not let an offline peer that missed the end of focus revive yesterday’s timer', () => {
    const focused = changePreparation(first, 'focus', 80_000);
    const closed = changePreparation(focused, 'close', 90_000);
    const next = changePreparation(closed, 'open', 95_000);
    expect(mergePreparation(next, focused)).toEqual(next);
    expect(mergePreparation(first, next)).toEqual(next);
    expect(mergePreparation(closed, next)).toEqual(next);
  });
  it('does not count a dismissal as focus or resurrect a dismissed round', () => {
    const closed = changePreparation(first, 'close', 80_000);
    expect(preparationLog([], closed)).toEqual([]);
    expect(mergePreparation(closed, later)).toEqual(closed);
    expect(preparationDue(closed)).toBeNull();
    expect(changePreparation(closed, 'open', 95_000).openedAt).toBe(95_000);
  });
  it('starts idle without auto-opening on restore, and keeps closed or active rounds as saved', () => {
    const fresh = restorePreparation(null);
    expect(fresh.round).toEqual(idlePreparation());
    expect(fresh.round).toMatchObject({ openedAt: 0, closedAt: 0, focusedAt: null });
    expect(preparationDue(fresh.round)).toBeNull();
    expect(changePreparation(fresh.round, 'focus', 10_000)).toEqual(fresh.round);
    expect(preparationLog([], changePreparation(fresh.round, 'focus', 10_000))).toEqual([]);

    const closed = changePreparation(changePreparation(first, 'focus', 20_000), 'close', 30_000);
    const restoredClosed = restorePreparation(JSON.stringify({ round: closed, history: [] }));
    expect(restoredClosed.round).toEqual(closed);
    expect(preparationDue(restoredClosed.round)).toBeNull();

    const restoredActive = restorePreparation(JSON.stringify({ round: first, history: [] }));
    expect(restoredActive.round).toEqual(first);
    expect(preparationDue(restoredActive.round)).toBe(301_000);
  });
  it('keeps reminder minutes chosen while idle and adopts an active peer when merging', () => {
    const idle = idlePreparation();
    const configured = changePreparation(idle, 10, 5_000);
    expect(preparationDue(configured)).toBeNull();
    expect(configured.minutes).toBe(10);
    const started = changePreparation(configured, 'open', 20_000);
    expect(preparationDue(started)).toBe(620_000);

    expect(mergePreparation(idle, first)).toEqual(first);
    expect(mergePreparation(first, idle)).toEqual(first);
    const idleSync = mergePreparation(idle, configured);
    expect(preparationDue(idleSync)).toBeNull();
    expect(idleSync.minutes).toBe(10);
  });
  it('restarts an active round without logging it and prevents peers from reviving the old start', () => {
    const restarted = changePreparation(first, 'restart', 120_000);
    expect(restarted.openedAt).toBe(120_001);
    expect(restarted.focusedAt).toBeNull();
    expect(restarted.closedAt).toBeNull();
    expect(restarted.previousClose).toBe(120_000);
    expect(preparationLog([], restarted)).toEqual([]);
    expect(mergePreparation(first, restarted)).toEqual(restarted);
    expect(mergePreparation(restarted, first)).toEqual(restarted);
  });
});
