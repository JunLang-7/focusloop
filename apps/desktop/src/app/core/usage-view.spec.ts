import { describe, expect, it } from 'vitest';
import { usageKey, usageRows } from './usage-view';

describe('daily usage', () => {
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
