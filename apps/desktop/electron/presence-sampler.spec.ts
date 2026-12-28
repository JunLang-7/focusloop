import { describe, expect, it } from 'vitest';
import { presenceRecordKey } from '@focusloop/shared-types';
import { createPresenceSampler } from './presence-sampler';

/**
 * A clock the spec drives. The sampler's one dependency on time is `now()`, injected for the same
 * reason the distraction sensor's is: an interval is a fact about the machine, not about the code.
 */
function harness() {
  let iso = '2026-01-01T00:00:00.000Z';
  const written = new Map<string, string>();
  const sampler = createPresenceSampler({
    store: {
      clearPresenceRecords: () => written.clear(),
      setMeta: (key, value) => {
        written.set(key, value);
      },
    },
    now: () => iso,
  });
  const atMinutes = (minutes: number): void => {
    iso = new Date(Date.parse('2026-01-01T00:00:00.000Z') + minutes * 60_000).toISOString();
  };
  return { sampler, written, atMinutes };
}

describe('accumulation', () => {
  it('forgets finished and live samples and starts a fresh baseline', () => {
    const { sampler, written, atMinutes } = harness();
    sampler.sample('old', true);
    atMinutes(1);
    sampler.sample('live', true);
    expect(written.size).toBe(1);
    sampler.clear();
    expect(sampler.log()).toEqual([]);
    expect(written.size).toBe(0);
    atMinutes(3);
    sampler.sample('live', true);
    expect(sampler.log()[0]?.observedMs).toBe(0);
  });

  it('counts the whole interval to the session, and only the focused part to the window', () => {
    const { sampler, atMinutes } = harness();
    // The first sample is the baseline: the clock starts here.
    sampler.sample('session-1', true);
    atMinutes(1);
    sampler.sample('session-1', true);
    atMinutes(2);
    sampler.sample('session-1', false);
    atMinutes(4);
    sampler.sample('session-1', false);
    const live = sampler.log().at(-1)!;
    expect(live).toEqual({
      sessionId: 'session-1',
      observedMs: 4 * 60_000,
      focusedMs: 1 * 60_000,
      focusedRatio: 0.25,
      endedAt: null,
    });
  });

  it('closes the record when the session ends, and starts a new one from its own baseline', () => {
    const { sampler, written, atMinutes } = harness();
    sampler.sample('session-1', true);
    atMinutes(1);
    sampler.sample(null, false);
    expect(sampler.log()).toHaveLength(1);
    expect(written.has(presenceRecordKey('session-1'))).toBe(true);
    // Whatever runs after the session ends is its own record, not the old one resumed.
    atMinutes(2);
    sampler.sample('session-2', false);
    atMinutes(3);
    sampler.sample('session-2', false);
    const live = sampler.log().at(-1)!;
    expect(live.sessionId).toBe('session-2');
    expect(live.observedMs).toBe(60_000);
    expect(live.focusedMs).toBe(0);
  });

  it('treats a clamped or rewound clock as a zero interval rather than a negative one', () => {
    const { sampler, atMinutes } = harness();
    sampler.sample('session-1', true);
    atMinutes(-1);
    sampler.sample('session-1', true);
    const live = sampler.log().at(-1)!;
    expect(live.observedMs).toBe(0);
    expect(live.focusedRatio).toBe(0);
  });
});

describe('flushing', () => {
  it('writes a finished record when the session is replaced by another one', () => {
    const { sampler, written, atMinutes } = harness();
    sampler.sample('session-1', true);
    atMinutes(1);
    sampler.sample('session-2', false);
    const raw = written.get(presenceRecordKey('session-1'));
    expect(raw).toBeDefined();
    const record = JSON.parse(raw!) as { endedAt: string; observedMs: number };
    expect(record.endedAt).toBe(new Date(Date.parse('2026-01-01T00:01:00.000Z')).toISOString());
    expect(record.observedMs).toBe(60_000);
    // The new session starts its own record from its own baseline.
    atMinutes(2);
    sampler.sample('session-2', false);
    const live = sampler.log().at(-1)!;
    expect(live.sessionId).toBe('session-2');
    expect(live.observedMs).toBe(60_000);
  });

  it('writes the running record on dispose, so a quit does not lose the last session', () => {
    const { sampler, written, atMinutes } = harness();
    sampler.sample('session-1', false);
    atMinutes(1);
    sampler.dispose();
    expect(written.has(presenceRecordKey('session-1'))).toBe(true);
    // And it stops: nothing is accumulated or written after the store's owner is closing.
    atMinutes(2);
    sampler.sample('session-1', true);
    expect(sampler.log()).toHaveLength(1);
  });
});
