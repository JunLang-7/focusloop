import { expect, it } from 'vitest';
import { clearPeerUsage, UsageLedger, pendingUsage, openUsageLedger } from './usage-sync';
import { createTestEngine } from './test-helpers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordUsage, limitedApp, blockedSites } from './usage-limits';

const day = '2026-12-30';
const group = 'group:douyin';
const rules = { enabled: true, limits: { [group]: 1 } };

it('restores peer totals from SQLite only under current consent, and persists revocation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'usage-ledger-'));
  const databasePath = join(dir, 'usage.sqlite');
  const grants = new Map([['phone', [group] as const]]);
  let db = createTestEngine({ databasePath });
  try {
    const update = { day, group, ms: 36000 };
    const first = openUsageLedger(db.store, 'desktop', grants, [day]);
    expect(first.receive('phone', update)).toBe(true);
    db.close();
    db = createTestEngine({ databasePath });
    const second = openUsageLedger(db.store, 'desktop', grants, [day]);
    expect(second.receive('phone', update)).toBe(false);
    expect(limitedApp(rules, second.combined(day, { [group]: 24000 }), 'douyin.exe')).toBe(true);
    const revoked = openUsageLedger(db.store, 'desktop', new Map(), [day]);
    expect(revoked.combined(day, {})).toEqual({});
    expect(() => second.receive('phone', { ...update, ms: 37000 })).toThrow('Stale usage ledger');
    expect(openUsageLedger(db.store, 'desktop', grants, [day]).combined(day, {})).toEqual({});
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

it('does not acknowledge failed writes or import counters for a different installation', () => {
  let raw: string | null = null;
  let fail = false;
  const store = {
    getMeta: () => raw,
    setMeta: (_key: string, value: string) => {
      if (fail) throw new Error('disk full');
      raw = value;
    },
  };
  const grants = new Map([['phone', [group] as const]]);
  const ledger = openUsageLedger(store, 'desktop', grants, [day]);
  const update = { day, group, ms: 30000 };
  fail = true;
  expect(() => ledger.receive('phone', update)).toThrow('disk full');
  expect(ledger.combined(day, {})).toEqual({});
  fail = false;
  expect(ledger.receive('phone', update)).toBe(true);
  expect(openUsageLedger(store, 'other', grants, [day]).combined(day, {})).toEqual({});
});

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

it('alerts once on crossing the shared threshold without recording peer time locally', () => {
  const totals: Record<string, number> = {};
  const remote = { [group]: 29000 };
  const local = (enabled: boolean) =>
    recordUsage({ ...rules, enabled }, totals, 'chrome.exe', 'www.douyin.com', 1000, remote);
  expect(local(false)).toBe(false);
  expect(totals).toEqual({});
  expect(local(true)).toBe(true);
  expect(local(true)).toBe(false);
  expect(totals[group]).toBe(2000);
  expect(remote[group]).toBe(29000);
  expect(recordUsage(rules, totals, 'editor.exe', '', 1000)).toBe(false);
  expect(recordUsage(rules, totals, 'douyin.exe', '', 58000)).toBe(false);
  expect(limitedApp(rules, totals, 'douyin.exe')).toBe(true);
});

it('prunes revoked scopes and expired days before persisting the new grants', () => {
  const db = createTestEngine();
  try {
    const prior = '2026-12-29';
    const grants = new Map([['phone', [group, 'group:browsers'] as const]]);
    const ledger = openUsageLedger(db.store, 'desktop', grants, [prior, day]);
    for (const date of [prior, day])
      for (const scope of [group, 'group:browsers']) {
        expect(ledger.receive('phone', { day: date, group: scope, ms: 5000 })).toBe(true);
      }
    ledger.configure(new Map([['phone', [group] as const]]), [day]);
    expect(ledger.combined(prior, {})).toEqual({});
    expect(ledger.combined(day, {})).toEqual({ [group]: 5000 });
    expect(ledger.receive('phone', { day, group: 'group:browsers', ms: 7000 })).toBe(false);
    const restored = openUsageLedger(db.store, 'desktop', grants, [prior, day]);
    expect(restored.combined(prior, {})).toEqual({});
    expect(restored.combined(day, {})).toEqual({ [group]: 5000 });
    clearPeerUsage(db.store);
    expect(openUsageLedger(db.store, 'desktop', grants, [day]).combined(day, {})).toEqual({});
  } finally {
    db.close();
  }
});
