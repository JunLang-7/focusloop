import { expect, it, vi } from 'vitest';
import { createUsage } from './usage';
import type { watchForeground } from './windows-usage';

function fixture() {
  const map = new Map<string, string>();
  let time = new Date(2026, 5, 2, 12).getTime();
  let sample: Parameters<typeof watchForeground>[0];
  const minimize = vi.fn();
  const stop = vi.fn();
  const watch = vi.fn((fn: typeof sample) => {
    sample = fn;
    return stop;
  });
  const open = () =>
    createUsage(
      { getMeta: (key) => map.get(key) ?? null, setMeta: (key, val) => map.set(key, val) },
      watch,
      () => time,
      true,
    );
  const app = open();
  expect(watch).not.toHaveBeenCalled();
  app.configure({ enabled: true, limits: { 'group:douyin': 1 } });
  const tick = (exe: string, ms = 1000) => {
    time += ms;
    sample(exe, 120, minimize);
  };
  return { tick, app, open, minimize, stop };
}

it('extends both Douyin surfaces for today only and restores blocking at the new limit', () => {
  const { app, tick, open, minimize } = fixture();
  tick('douyin.exe');
  for (let i = 0; i < 60; i++) tick('douyin.exe');
  expect(app.browser('edge', '')).toContain('douyin.com');
  expect(() => app.extend('app:other.exe')).toThrow();
  expect(app.extend('group:douyin').settings.limits['group:douyin']).toBe(1);
  expect(() => app.extend('group:douyin')).toThrow();
  app.dispose();
  const next = open();
  expect(next.browser('chrome', '')).toEqual([]);
  tick('douyin.exe');
  for (let i = 0; i < 299; i++) tick('douyin.exe');
  expect(minimize).toHaveBeenCalledTimes(1);
  tick('douyin.exe');
  expect(minimize).toHaveBeenCalledTimes(2);
  expect(next.browser('chrome', '')).toContain('douyin.com');
  tick('douyin.exe', 86400000);
  expect(next.snapshot().extraMinutes).toEqual({});
});

it('shares one clock across native and web video, persists limits and enforces re-entry', () => {
  const { app, tick, open, minimize, stop } = fixture();
  tick('douyin.exe');
  for (let i = 0; i < 30; i++) tick('抖音.exe');
  for (let i = 0; i < 30; i++) {
    expect(app.browser('chrome', 'www.douyin.com')).toEqual([]);
    tick('chrome.exe');
  }
  expect(app.snapshot().usedMs).toMatchObject({
    'group:douyin': 60000,
    'group:browsers': 30000,
    'app:douyin.exe': 30000,
  });
  expect(app.browser('edge', '')).toContain('douyin.com');
  app.dispose();
  expect(stop).toHaveBeenCalledOnce();
  const reopened = open();
  tick('Douyin.exe');
  tick('other.exe');
  tick('douyin.exe');
  expect(minimize).toHaveBeenCalledTimes(2);
  reopened.clear();
  expect(reopened.browser('chrome', '')).toEqual([]);
  reopened.configure({ enabled: false, limits: {} });
  tick('douyin.exe');
  expect(reopened.snapshot().usedMs).toEqual({});
});

it('rejects stale tabs, lock gaps, suspend and previous days', () => {
  const { app, tick } = fixture();
  app.browser('chrome', 'douyin.com');
  tick('chrome.exe');
  tick('chrome.exe', 5000);
  tick('chrome.exe');
  tick('');
  tick('unknown.exe');
  expect(app.snapshot().usedMs).toEqual({ 'app:chrome.exe': 1000, 'group:browsers': 1000 });
  tick('unknown.exe', 86400000);
  expect(app.snapshot().usedMs).toEqual({});
});
