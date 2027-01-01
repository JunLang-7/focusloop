import { describe, expect, it } from 'vitest';
import {
  aliasTarget,
  repairAlias,
  douyinBreakdown,
  remainingSeconds,
  usageKey,
  usageRows,
} from './usage-view';

describe('daily usage', () => {
  it('ranks exact durations and rounds remaining time up to the next second', () => {
    const rows = usageRows({
      day: '2026-12-30',
      status: 'running',
      connectedBrowsers: [],
      settings: { enabled: true, limits: { 'app:a.exe': 1, 'group:douyin': 1 } },
      usedMs: { 'app:a.exe': 59999, 'app:b.exe': 59500, 'group:douyin': 61001 },
    });
    expect(rows.map((r) => r.key)).toEqual([
      'group:douyin',
      'app:a.exe',
      'app:b.exe',
      'group:browsers',
    ]);
    expect(rows.map(remainingSeconds)).toEqual([0, 1, null, null]);
    expect(remainingSeconds({ min: 1, sec: 0, limit: 1 })).toBe(0);
  });
  it('normalizes rules and validates whole daily minutes', () => {
    expect(usageKey('app', ' GAME.EXE ', 1)).toBe('app:game.exe');
    expect(usageKey('site', 'Example.COM', 1440)).toBe('site:example.com');
    for (const group of ['group:browsers', 'group:douyin']) {
      expect(usageKey(group, '', 60)).toBe(group);
    }
    for (const invalid of [0, 1.5, 1441, NaN]) {
      expect(usageKey('group:browsers', '', invalid)).toBeNull();
    }
    expect(usageKey('app', 'folder/game.exe', 30)).toBeNull();
    expect(usageKey('site', 'https://example.com', 30)).toBeNull();
  });

  it('folds exact host intervals into parent limits and keeps distinct rules editable', () => {
    const rows = usageRows({
      settings: { enabled: true, limits: { 'site:example.com': 1, 'site:b.example.com': 2 } },
      day: '2026-01-01',
      status: 'running',
      connectedBrowsers: ['chrome', 'edge'],
      usedMs: {
        'site:example.com': 10000,
        'site:a.example.com': 20000,
        'site:x.b.example.com': 30000,
        'site:notexample.com': 5000,
        'group:browsers': 65000,
        'app:chrome.exe': 65000,
      },
    });
    expect(remainingSeconds(rows.find((r) => r.key === 'site:example.com')!)).toBe(0);
    expect(rows.filter((r) => r.key.startsWith('site:'))).toEqual([
      { key: 'site:example.com', min: 1, sec: 0, limit: 1 },
      { key: 'site:b.example.com', min: 0, sec: 30, limit: 2 },
      { key: 'site:notexample.com', min: 0, sec: 5, limit: undefined },
    ]);
    expect(rows.filter((r) => r.key === 'group:browsers')).toEqual([
      { key: 'group:browsers', min: 1, sec: 5, limit: undefined },
    ]);
    expect(rows.find((r) => r.key === 'group:douyin')?.min).toBe(0);
  });
});

it('keeps browser totals out of the Douyin split and leaves peer time unattributed', () => {
  const used = {
    'app:douyin.exe': 35000,
    'site:douyin.com': 25000,
    'app:chrome.exe': 80000,
    'group:browsers': 80000,
    'group:douyin': 60000,
  };
  expect(douyinBreakdown(used)).toEqual({ app: 35000, web: 25000, remote: 0 });
  expect(douyinBreakdown({ ...used, 'group:douyin': 91000 })).toEqual({
    app: 35000,
    web: 25000,
    remote: 31000,
  });
  expect(douyinBreakdown({ 'group:douyin': 30000 })).toEqual({ app: 0, web: 0, remote: 30000 });
});
it('matches executable aliases and never silently broadens a Douyin subdomain limit', () => {
  expect(usageKey('app', '抖音.exe', 5)).toBe('app:douyin.exe');
  expect(usageKey('app', 'EDGE.exe', 5)).toBe('app:msedge.exe');
  for (const host of ['www.douyin.com', 'v.iesdouyin.com', 'douyinvod.com', 'douyincdn.com'])
    expect(usageKey('site', host, 5)).toBeNull();
  expect(usageKey('site', 'douyin.com', 5)).toBe('site:douyin.com');
  expect(usageKey('site', 'notdouyin.com', 5)).toBe('site:notdouyin.com');
});

it('repairs legacy budgets only on request and preserves conflicting rules', () => {
  const limits = { 'app:抖音.exe': 20, 'group:douyin': 30 };
  expect(repairAlias(limits, 'app:抖音.exe')).toEqual({ 'app:douyin.exe': 20, 'group:douyin': 30 });
  expect(limits['app:抖音.exe']).toBe(20);
  expect(repairAlias({ ...limits, 'app:douyin.exe': 5 }, 'app:抖音.exe')).toBeNull();
  expect(repairAlias({ 'site:v.iesdouyin.com': 10 }, 'site:v.iesdouyin.com')).toEqual({
    'site:douyin.com': 10,
  });
  expect(aliasTarget('app:edge.exe')).toBe('app:msedge.exe');
  for (const key of ['group:douyin', 'site:example.com', 'app:douyin.exe', 'site:douyin.com'])
    expect(aliasTarget(key)).toBeNull();
});
