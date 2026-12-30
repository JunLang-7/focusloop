import { expect, it } from 'vitest';
import { UsageLedger, pendingUsage } from './usage-sync';
import { limitedApp, blockedSites } from './usage-limits';

const day = '2026-12-30';
const group = 'group:douyin';
const rules = { enabled: true, limits: { [group]: 1 } };

it('replays only granted local counters and converges after offline use and reordered retries', () => {
  const a = new UsageLedger('a'),
    b = new UsageLedger('b');
  a.configure(new Map([['b', [group]]]), [day]);
  b.configure(new Map([['a', [group]]]), [day]);
  const phone = {
    [group]: 35000,
    'app:private.exe': 5,
    'site:private.test': 6,
    'group:browsers': 7,
  };
  const desktop = { [group]: 25000 };
  const updates = pendingUsage(new Map([[day, phone]]), [group]);
  expect(updates).toEqual([{ day, group, ms: 35000 }]);
  expect(limitedApp(rules, a.combined(day, desktop), 'douyin.exe')).toBe(false);
  expect(a.receive('b', updates[0])).toBe(true);
  expect(a.receive('b', updates[0])).toBe(false);
  expect(a.receive('b', { day, group, ms: 30000 })).toBe(false);
  b.receive('a', { day, group, ms: 25000 });
  expect(a.combined(day, desktop)[group]).toBe(b.combined(day, phone)[group]);
  expect(limitedApp(rules, a.combined(day, desktop), 'douyin.exe')).toBe(true);
  expect(blockedSites(rules, b.combined(day, phone), 'chrome')).toContain('douyin.com');
  expect(desktop[group]).toBe(25000);
});

it('rejects unpaired, self, malformed, out-of-window and revoked counters', () => {
  const ledger = new UsageLedger('a');
  const update = { day, group, ms: 1000 };
  ledger.configure(
    new Map([
      ['b', [group]],
      ['a', [group]],
    ]),
    [day],
  );
  for (const peer of ['a', 'c']) expect(ledger.receive(peer, update)).toBe(false);
  for (const change of [
    { day: '2026-12-31' },
    { group: 'group:browsers' },
    { ms: -1 },
    { ms: Infinity },
    { ms: 1.2 },
    { ms: 172800001 },
    { peer: 'c' },
  ])
    expect(ledger.receive('b', { ...update, ...change })).toBe(false);
  ledger.receive('b', update);
  ledger.configure(new Map(), [day]);
  expect(ledger.receive('b', update)).toBe(false);
  expect(ledger.combined(day, {})).toEqual({});
});
