import { expect, it } from 'vitest';
import {
  addUsage,
  blockedSites,
  limitedApp,
  usageBudget,
  type UsageInterval,
} from './usage-limits';

it('combines child domains without counting unrelated suffixes', () => {
  const settings = { enabled: true, limits: { 'site:example.org': 1 } };
  const totals = { 'site:a.example.org': 30000, 'site:notexample.org': 40000 };
  expect(blockedSites(settings, totals, 'chrome')).toEqual([]);
  addUsage(totals, 'msedge.exe', 'b.example.org', 30000);
  expect(blockedSites(settings, totals, 'chrome')).toEqual(['example.org']);
});

it('shares Douyin time across desktop and browser at the minute boundary', () => {
  const settings = { enabled: true, limits: { 'group:douyin': 1 } };
  const totals = {};
  addUsage(totals, 'C:\\Apps\\DouYin.EXE', 'douyin.com', 30000);
  addUsage(totals, 'Chrome.exe', 'WWW.Douyin.com.', 29999);
  expect(blockedSites(settings, totals, 'edge')).toEqual([]);
  addUsage(totals, 'msedge.exe', 'v.iesdouyin.com', 1);
  expect(totals).toEqual({
    'app:douyin.exe': 30000,
    'app:chrome.exe': 29999,
    'app:msedge.exe': 1,
    'site:douyin.com': 30000,
    'group:douyin': 60000,
    'group:browsers': 30000,
  });
  expect(limitedApp(settings, totals, '抖音.exe')).toBe(true);
  expect(limitedApp(settings, totals, 'chrome.exe')).toBe(false);
  expect(blockedSites(settings, totals, 'chrome')).toContain('douyin.com');
});

it('keeps browser-specific and aggregate limits separate', () => {
  const totals = {};
  addUsage(totals, 'msedge.exe', 'notdouyin.com', 60000);
  addUsage(totals, 'firefox.exe', '', 60000);
  const settings = { enabled: true, limits: { 'app:msedge.exe': 1, 'site:notdouyin.com': 1 } };
  expect(blockedSites(settings, totals, 'edge')).toEqual(['*']);
  expect(blockedSites(settings, totals, 'chrome')).toEqual(['notdouyin.com']);
  expect(totals).not.toHaveProperty('group:douyin');
  const all = { enabled: true, limits: { 'group:browsers': 2 } };
  expect(blockedSites(all, totals, 'chrome')).toEqual(['*']);
  expect(limitedApp(all, totals, 'brave.exe')).toBe(true);
  expect(blockedSites({ ...all, enabled: false }, totals, 'edge')).toEqual([]);
});

it('records protected apps, ignores stale hosts and rejects invalid durations', () => {
  const totals = {};
  for (const ms of [NaN, Infinity, -1, 0]) addUsage(totals, 'chrome.exe', 'example.org', ms);
  addUsage(totals, 'Explorer.exe', 'example.org', 60000);
  addUsage(totals, 'game.exe', '', 60000);
  expect(totals).toEqual({ 'app:explorer.exe': 60000, 'app:game.exe': 60000 });
  const settings = { enabled: true, limits: { 'app:explorer.exe': 1, 'app:game.exe': 1 } };
  expect(limitedApp(settings, totals, 'explorer.exe')).toBe(false);
  expect(limitedApp(settings, totals, 'GAME.EXE')).toBe(true);
});

const web: UsageInterval = {
  appId: 'edge',
  browser: true,
  hostname: 'WWW.Douyin.com.',
  active: true,
  durationMs: 1000,
};
const site = { kind: 'site', domain: 'douyin.com' } as const;

it('counts matching browser and site once per group and stops at the exact limit', () => {
  expect(usageBudget([site, { kind: 'browsers' }], 1000, [web])).toEqual({
    usedMs: 1000,
    remainingMs: 0,
    reached: true,
  });
});

it('combines app and web activity without lookalikes, idle or invalid intervals', () => {
  const samples = [
    web,
    { ...web, browser: false, appId: 'douyin' },
    { ...web, hostname: 'notdouyin.com' },
    { ...web, hostname: 'douyin.com.example' },
    { ...web, active: false },
    { ...web, durationMs: NaN },
  ];
  expect(usageBudget([site, { kind: 'app', id: 'douyin' }], 3000, samples)).toEqual({
    usedMs: 2000,
    remainingMs: 1000,
    reached: false,
  });
});

it.each([
  'textinputhost',
  'sechealthui',
  'credentialuibroker',
  'runtimebroker',
  'osk',
  'magnify',
  'narrator',
  'utilman',
])('keeps Windows helper %s available after the budget expires', (name) => {
  const key = 'app:' + name + '.exe';
  expect(limitedApp({ enabled: true, limits: { [key]: 1 } }, { [key]: 60000 }, name)).toBe(false);
});
