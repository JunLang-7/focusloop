import { expect, it, vi } from 'vitest';
import { createUsage } from './usage';
import type { watchForeground } from './windows-usage';

function fixture(warn = vi.fn()) {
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
      warn,
    );
  const app = open();
  expect(watch).not.toHaveBeenCalled();
  app.configure({ enabled: true, limits: { 'group:douyin': 1 } });
  const tick = (exe: string, ms = 1000, idle = 120, issue?: 'denied') => {
    time += ms;
    sample(exe, idle, minimize, issue);
  };
  return {
    advance: (ms: number) => {
      time += ms;
    },
    tick,
    app,
    open,
    minimize,
    stop,
    map,
  };
}

it('restores the same local date across clock changes and restart, then erases every date', () => {
  const { app, tick, open, map } = fixture();
  tick('a.exe');
  tick('a.exe');
  const read = () => JSON.parse(map.get('usage-today-v1')!);
  const id = read().deviceId;
  expect(id).toBeTruthy();
  tick('b.exe', 86400000);
  expect(app.snapshot()).toMatchObject({ hasHistory: true, usedMs: {} });
  tick('b.exe');
  expect(read().deviceId).toBe(id);
  app.dispose();
  const next = open();
  tick('a.exe', -86400000);
  expect(next.snapshot().usedMs).toEqual({ 'app:a.exe': 1000 });
  next.clear();
  expect(read()).toBeNull();
  tick('b.exe', 86400000);
  expect(next.snapshot().hasHistory).toBe(false);
  tick('b.exe');
  expect(read().deviceId).not.toBe(id);
});

it('combines two offline controllers without echo and enforces both surfaces after restart', () => {
  const a = fixture(),
    b = fixture();
  const group = 'group:douyin';
  const allow = new Map([['b', [group] as const]]);
  a.app.authorizePeers(allow);
  b.app.authorizePeers(new Map([['a', [group]]]));
  a.tick('douyin.exe');
  b.tick('chrome.exe');
  for (let i = 0; i < 30; i++) {
    a.tick('douyin.exe');
    b.app.browser('chrome', 'www.douyin.com');
    b.tick('chrome.exe');
  }
  const [update] = b.app.outgoingUsage('a');
  expect(a.app.receiveUsage('unknown', update)).toBe(false);
  expect(a.app.receiveUsage('b', update)).toBe(true);
  expect(a.app.receiveUsage('b', update)).toBe(false);
  expect(a.app.outgoingUsage('b')).toEqual([{ day: a.app.snapshot().day, group, ms: 30000 }]);
  expect(b.app.receiveUsage('a', a.app.outgoingUsage('b')[0])).toBe(true);
  expect(b.app.browser('edge', '')).toContain('douyin.com');
  a.app.dispose();
  const restarted = a.open();
  expect(restarted.outgoingUsage('b')).toEqual([]);
  restarted.authorizePeers(allow);
  a.tick('douyin.exe');
  expect(a.minimize).toHaveBeenCalledOnce();
  expect(restarted.snapshot().usedMs[group]).toBe(60000);
  restarted.extend(group);
  expect(restarted.browser('chrome', '')).toEqual([]);
  restarted.authorizePeers(new Map());
  expect(restarted.snapshot().usedMs[group]).toBe(30000);
  expect(restarted.receiveUsage('b', update)).toBe(false);
  b.app.clear();
  expect(b.app.outgoingUsage('a')).toEqual([]);
  expect(b.app.receiveUsage('a', update)).toBe(false);
});

it('bounds device history to seven active local dates', () => {
  const { tick, map } = fixture();
  for (let i = 0; i < 10; i++) {
    tick('a.exe', 86400000);
    tick('a.exe');
  }
  expect(Object.keys(JSON.parse(map.get('usage-today-v1')!).history)).toHaveLength(6);
});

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

it('warns once across restart and linked targets, then again after an explicit extension', () => {
  const warn = vi.fn();
  const { app, tick, open } = fixture(warn);
  tick('douyin.exe');
  for (let i = 0; i < 29; i++) tick('douyin.exe');
  expect(warn).not.toHaveBeenCalled();
  app.browser('chrome', 'www.douyin.com');
  tick('chrome.exe');
  expect(warn).toHaveBeenCalledTimes(1);
  app.dispose();
  const next = open();
  tick('douyin.exe');
  for (let i = 0; i < 30; i++) tick('douyin.exe');
  expect(warn).toHaveBeenCalledTimes(1);
  next.extend('group:douyin');
  for (let i = 0; i < 240; i++) tick('douyin.exe');
  expect(warn).toHaveBeenCalledTimes(2);
});

it('coalesces parent and browser warnings without losing enforcement on notification failure', () => {
  const warn = vi.fn(() => {
    throw new Error('unavailable');
  });
  const { app, tick, minimize } = fixture(warn);
  app.configure({
    enabled: true,
    limits: { 'site:example.org': 2, 'group:browsers': 2, 'app:chrome.exe': 1 },
  });
  tick('chrome.exe');
  for (let i = 0; i < 60; i++) {
    app.browser('chrome', 'x.example.org');
    tick('chrome.exe');
  }
  expect(warn).toHaveBeenCalledTimes(2);
  expect(minimize).toHaveBeenCalledOnce();
  expect(app.snapshot().status).toBe('running');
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

it('pauses at five minutes and never charges idle or denied gaps on return', () => {
  const { app, tick } = fixture();
  tick('demo.exe');
  tick('demo.exe', 1000, 299);
  tick('demo.exe', 1000, 300);
  expect(app.snapshot().status).toBe('idle');
  tick('demo.exe', 1000, 0);
  tick('', 1000, 0, 'denied');
  expect(app.snapshot().status).toBe('denied');
  tick('');
  expect(app.snapshot().status).toBe('unidentified');
  tick('demo.exe');
  tick('demo.exe');
  expect(app.snapshot().status).toBe('running');
  expect(app.snapshot().usedMs).toEqual({ 'app:demo.exe': 2000 });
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

it('keeps sampling paused after wake until unlocked and discards late samples and browser tabs', () => {
  const { app, tick, stop } = fixture();
  tick('chrome.exe');
  app.setPaused('lock', true);
  app.setPaused('sleep', true);
  expect(stop).toHaveBeenCalledOnce();
  app.setPaused('sleep', false);
  app.browser('chrome', 'www.douyin.com');
  tick('chrome.exe');
  tick('chrome.exe');
  expect(app.snapshot().usedMs).toEqual({});
  app.setPaused('lock', false);
  tick('chrome.exe');
  app.setPaused('lock', false);
  tick('chrome.exe');
  expect(app.snapshot().usedMs).toEqual({ 'app:chrome.exe': 1000, 'group:browsers': 1000 });
  app.setPaused('sleep', true);
  app.configure({ enabled: false, limits: {} });
  app.setPaused('sleep', false);
  tick('chrome.exe');
  tick('chrome.exe');
  expect(app.snapshot().usedMs['app:chrome.exe']).toBe(1000);
  app.dispose();
});

it('gates authorized peer retries on both lock and sleep, then forgets links on clear', () => {
  vi.useFakeTimers();
  try {
    const { app, tick } = fixture();
    const dial = vi.fn(() => {
      throw new Error('simulated offline');
    });
    app.configureLinks(
      new Map([['peer', { secret: 'a'.repeat(64), groups: ['group:douyin'], dial }]]),
    );
    tick('douyin.exe');
    tick('douyin.exe');
    const row = { day: app.snapshot().day, group: 'group:douyin', ms: 5000 };
    expect(dial).toHaveBeenCalledOnce();
    app.setPaused('sleep', true);
    app.setPaused('lock', true);
    app.setPaused('sleep', false);
    vi.advanceTimersByTime(60000);
    expect(dial).toHaveBeenCalledOnce();
    expect(app.outgoingUsage('peer')).toEqual([]);
    expect(app.receiveUsage('peer', row)).toBe(false);
    app.setPaused('lock', false);
    expect(dial).toHaveBeenCalledTimes(2);
    expect(app.outgoingUsage('peer')).toHaveLength(1);
    expect(app.receiveUsage('peer', row)).toBe(true);
    app.clear();
    app.setPaused('lock', true);
    app.setPaused('lock', false);
    vi.advanceTimersByTime(60000);
    expect(dial).toHaveBeenCalledTimes(2);
    expect(app.receiveUsage('peer', row)).toBe(false);
    app.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it('enforces a shared minute across two isolated controllers over loopback and stops on revoke', async () => {
  const { dialUsagePeer } = await import('./bridge/usage-link');
  const a = fixture(),
    b = fixture();
  const host = '127.0.0.1',
    group = 'group:douyin',
    secret = 'b'.repeat(64);
  try {
    a.tick('douyin.exe');
    b.tick('chrome.exe');
    for (let i = 0; i < 30; i++) {
      a.tick('douyin.exe');
      b.app.browser('chrome', 'www.douyin.com');
      b.tick('chrome.exe');
    }
    expect(a.app.snapshot().sharing).toBe(false);
    const port = await a.app.hostUsage(host, 'b', secret, [group]);
    expect(a.app.snapshot().peerConnected).toBe(false);
    b.app.configureLinks(
      new Map([['a', { secret, groups: [group], dial: () => dialUsagePeer(host, port) }]]),
    );
    await vi.waitFor(() => {
      expect(a.app.snapshot().usedMs[group]).toBe(60000);
      expect(b.app.browser('chrome', '')).toContain('douyin.com');
    });
    expect(a.app.snapshot().peerConnected).toBe(true);
    expect(b.app.snapshot().peerConnected).toBe(true);
    expect(a.app.snapshot().sharing).toBe(true);
    expect(b.app.snapshot().sharing).toBe(true);
    expect(JSON.stringify(a.app.snapshot())).not.toContain(secret);
    a.tick('douyin.exe');
    expect(a.minimize).toHaveBeenCalledOnce();
    a.app.setPaused('lock', true);
    expect(a.app.snapshot().peerConnected).toBe(false);
    await vi.waitFor(() => expect(b.app.snapshot().peerConnected).toBe(false));
    expect(a.app.isHostingUsage()).toBe(false);
    a.app.setPaused('lock', false);
    await vi.waitFor(() => expect(a.app.isHostingUsage()).toBe(true));
    await vi.waitFor(() => expect(a.app.snapshot().peerConnected).toBe(true), { timeout: 5000 });
    a.app.configureLinks(new Map());
    expect(a.app.isHostingUsage()).toBe(false);
    expect(a.app.snapshot().usedMs[group]).toBeLessThan(60000);
    b.app.configureLinks(new Map());
    expect(a.app.snapshot().sharing).toBe(false);
    expect(b.app.snapshot().sharing).toBe(false);
    expect(b.app.browser('chrome', '')).toEqual([]);
  } finally {
    a.app.dispose();
    b.app.dispose();
  }
});

it('warns when a remote increment crosses the shared threshold, without replaying on duplicates', () => {
  const warn = vi.fn();
  const { app, tick } = fixture(warn);
  const group = 'group:douyin';
  app.authorizePeers(new Map([['peer', [group]]]));
  tick('douyin.exe');
  tick('douyin.exe');
  const row = { day: app.snapshot().day, group, ms: 29000 };
  expect(app.receiveUsage('peer', row)).toBe(true);
  expect(warn).toHaveBeenCalledOnce();
  expect(app.receiveUsage('peer', row)).toBe(false);
  app.receiveUsage('peer', { ...row, ms: 59000 });
  expect(warn).toHaveBeenCalledOnce();
  app.extend(group);
  warn.mockImplementation(() => {
    throw new Error('notification unavailable');
  });
  expect(app.receiveUsage('peer', { ...row, ms: 299000 })).toBe(true);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(app.receiveUsage('peer', { ...row, ms: 359000 })).toBe(true);
  expect(app.browser('chrome', '')).toContain('douyin.com');
  app.dispose();
});

it('stops peer retries and refuses browser and peer traffic immediately after external data reset', () => {
  vi.useFakeTimers();
  try {
    const { app, map, tick, stop } = fixture();
    const dial = vi.fn(() => {
      throw new Error('offline');
    });
    app.configureLinks(
      new Map([['peer', { secret: 'c'.repeat(64), groups: ['group:douyin'], dial }]]),
    );
    tick('douyin.exe');
    tick('douyin.exe');
    const row = { day: app.snapshot().day, group: 'group:douyin', ms: 60000 };
    app.receiveUsage('peer', row);
    expect(app.browser('chrome', '')).toContain('douyin.com');
    map.clear();
    expect(app.browser('chrome', '')).toEqual([]);
    expect(app.outgoingUsage('peer')).toEqual([]);
    expect(app.receiveUsage('peer', row)).toBe(false);
    vi.advanceTimersByTime(60000);
    expect(dial).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(app.snapshot().sharing).toBe(false);
    expect(map.size).toBe(0);
    app.dispose();
  } finally {
    vi.useRealTimers();
  }
});

it('splits a short foreground sample across local midnight without losing either day', () => {
  const { app, tick, open } = fixture();
  tick('douyin.exe', 12 * 3600000 - 400);
  app.authorizePeers(new Map([['peer', ['group:douyin']]]));
  tick('douyin.exe', 1000);
  expect(app.snapshot().usedMs['app:douyin.exe']).toBe(600);
  app.dispose();
  const restarted = open();
  restarted.authorizePeers(new Map([['peer', ['group:douyin']]]));
  expect(restarted.outgoingUsage('peer')).toEqual([
    { day: '2026-06-02', group: 'group:douyin', ms: 400 },
    { day: '2026-06-03', group: 'group:douyin', ms: 600 },
  ]);
  restarted.dispose();
});

it('keeps a local extension after restart when the limit was reached entirely on a peer', () => {
  const { app, open, tick } = fixture();
  const group = 'group:douyin';
  const grants = new Map([['peer', [group] as const]]);
  app.authorizePeers(grants);
  app.receiveUsage('peer', { day: app.snapshot().day, group, ms: 60000 });
  expect(app.browser('chrome', '')).toContain('douyin.com');
  app.extend(group);
  app.dispose();
  const restarted = open();
  restarted.authorizePeers(grants);
  expect(restarted.snapshot().extraMinutes?.[group]).toBe(5);
  expect(restarted.browser('chrome', '')).toEqual([]);
  tick('demo.exe', 86400000);
  expect(restarted.snapshot().extraMinutes?.[group]).toBeUndefined();
  tick('demo.exe', -86400000);
  expect(restarted.snapshot().extraMinutes?.[group]).toBe(5);
  restarted.dispose();
});

it('preserves both portions when the panel refreshes before the first midnight sample', () => {
  const { app, tick, advance } = fixture();
  tick('douyin.exe', 12 * 3600000 - 400);
  advance(500);
  expect(app.snapshot().usedMs).toEqual({});
  tick('douyin.exe', 500);
  expect(app.snapshot().usedMs['app:douyin.exe']).toBe(600);
  advance(-1000);
  expect(app.snapshot().usedMs['app:douyin.exe']).toBe(400);
  app.dispose();
});

it('requires a new site report after idle even if the previous tab is still fresh', () => {
  const { app, tick } = fixture();
  app.browser('chrome', 'douyin.com');
  tick('chrome.exe', 500, 300);
  tick('chrome.exe', 500, 0);
  tick('chrome.exe', 500, 0);
  expect(app.snapshot().usedMs).toEqual({ 'app:chrome.exe': 500, 'group:browsers': 500 });
  app.browser('chrome', 'douyin.com');
  tick('chrome.exe', 500, 0);
  expect(app.snapshot().usedMs['group:douyin']).toBe(500);
  app.dispose();
});

it('does not repeat a minimize request for duplicate foreground samples', () => {
  const { app, tick, minimize } = fixture();
  tick('douyin.exe');
  for (let i = 0; i < 60; i++) tick('douyin.exe');
  tick('douyin.exe', 0);
  expect(minimize).toHaveBeenCalledTimes(1);
  expect(app.snapshot().usedMs['group:douyin']).toBe(60000);
  tick('douyin.exe');
  expect(minimize).toHaveBeenCalledTimes(2);
  app.dispose();
});
it('does not reuse a previous foreground tab after switching away and back', () => {
  const { app, tick } = fixture();
  tick('chrome.exe');
  app.browser('chrome', 'douyin.com');
  tick('chrome.exe');
  tick('editor.exe');
  tick('chrome.exe');
  expect(app.snapshot().usedMs['group:douyin']).toBe(1000);
  expect(app.snapshot().usedMs['group:browsers']).toBe(2000);
  expect(app.snapshot().connectedBrowsers).toContain('chrome');
  app.browser('chrome', 'www.douyin.com');
  tick('chrome.exe');
  expect(app.snapshot().usedMs['group:douyin']).toBe(2000);
  app.dispose();
});
