import { afterEach, expect, it, vi } from 'vitest';
import { startUsage } from './usage';
import manifest from '../manifest.json';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('declares the MV3 blocking permission and keeps tab access optional', () => {
  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toContain('declarativeNetRequest');
  expect(manifest.optional_permissions).toEqual(['tabs']);
  expect(manifest.permissions).not.toContain('tabs');
});

it.each(['expiry', 'disconnect', 'disable'])(
  'limits redirects and clears rules on %s',
  async (reason) => {
    vi.useFakeTimers();
    const token = 'a'.repeat(20);
    const settings = { usage: false, token, port: 4567 };
    const win = { focused: true, id: 1 };
    const tab = { id: 2, windowId: 1, active: true, url: 'https://a.douyin.com/private?q=1' };
    const update = vi.fn(async () => {});
    const query = vi.fn(async () => [tab]);
    const rules = vi.fn(async () => {});
    const event = { addListener: vi.fn() };
    const changed = vi.fn();
    const messages = vi.fn();
    const key = 'focusloop-bridge-settings';
    vi.stubGlobal('chrome', {
      storage: {
        local: { get: async () => ({ [key]: settings }) },
        onChanged: { addListener: changed },
      },
      runtime: { onMessage: { addListener: messages }, getURL: (path: string) => path },
      alarms: { onAlarm: event },
      permissions: { contains: async () => true, onRemoved: event },
      windows: { getLastFocused: async () => ({ ...win }) },
      tabs: { query, update, get: async () => ({ ...tab }) },
      declarativeNetRequest: {
        updateSessionRules: rules,
        RuleActionType: { BLOCK: 'block' },
        ResourceType: { MAIN_FRAME: 'main_frame' },
      },
    });
    vi.stubGlobal('navigator', { userAgent: 'Edg/130' });
    const send = vi.fn();
    let ws!: WebSocket;
    class FakeSocket {
      static OPEN = 1;
      readyState = 1;
      send = send;
      close = vi.fn();
      constructor(url: string) {
        expect(url).toBe('ws://127.0.0.1:4567/usage');
        ws = this as unknown as WebSocket;
      }
    }
    vi.stubGlobal('WebSocket', FakeSocket);
    startUsage();
    await vi.advanceTimersByTimeAsync(0);
    expect(ws).toBeUndefined();
    const toggle = async (usage: boolean) => {
      settings.usage = usage;
      changed.mock.calls[0]?.[0]({ [key]: {} }, 'local');
      await vi.advanceTimersByTimeAsync(0);
    };
    await toggle(true);
    const policy = (blocked: string[]) =>
      ws.onmessage?.(
        new MessageEvent('message', { data: JSON.stringify({ type: 'USAGE_POLICY', blocked }) }),
      );
    const tick = () => vi.advanceTimersByTimeAsync(1000);
    policy(['douyin.com']);
    await tick();
    expect(query).toHaveBeenCalledWith({ active: true, lastFocusedWindow: true });
    expect(JSON.parse(send.mock.calls[0]?.[0])).toEqual({
      token,
      type: 'USAGE',
      browser: 'edge',
      host: 'a.douyin.com',
    });
    expect(update).toHaveBeenCalledWith(2, { url: 'blocked.html' });
    // The window loses focus while the active tab query is in flight.
    query.mockImplementationOnce(async () => {
      win.focused = false;
      return [tab];
    });
    policy(['douyin.com']);
    await tick();
    expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
    expect(update).toHaveBeenCalledTimes(1);
    win.focused = true;
    policy(['douyin.com']);
    // The tab navigates away between the initial query and enforcement.
    const stale = { ...tab };
    tab.url = 'https://notdouyin.com';
    query.mockResolvedValueOnce([stale]);
    await tick();
    expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
    expect(update).toHaveBeenCalledTimes(1);
    policy(['douyin.com']);
    await tick();
    tab.active = false;
    tab.url = 'https://douyin.com';
    await tick();
    expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
    tab.active = true;
    win.focused = false;
    await tick();
    expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
    win.focused = true;
    policy(['douyin.com']);
    Object.assign(tab, { pendingUrl: 'https://example.org/' });
    await tick();
    expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
    Object.assign(tab, { pendingUrl: undefined, windowId: 2 });
    await tick();
    expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
    tab.windowId = 1;
    for (const field of ['incognito', 'discarded', 'frozen']) {
      policy(['douyin.com']);
      Object.assign(tab, { [field]: true });
      await tick();
      expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
      expect(update).toHaveBeenCalledTimes(1);
      Object.assign(tab, { [field]: false });
    }
    for (const state of [{ incognito: true }, { state: 'minimized' }]) {
      policy(['douyin.com']);
      Object.assign(win, state);
      const count = query.mock.calls.length;
      await tick();
      expect(query).toHaveBeenCalledTimes(count);
      expect(JSON.parse(send.mock.lastCall?.[0]).host).toBe('');
      Object.assign(win, { incognito: false, state: 'normal' });
    }
    policy(['*']);
    await tick();
    expect(update).toHaveBeenCalledTimes(1);
    expect(rules.mock.lastCall).toEqual([
      {
        removeRuleIds: [10001],
        addRules: [
          {
            id: 10001,
            action: { type: 'block' },
            condition: { regexFilter: '^https?://', resourceTypes: ['main_frame'] },
          },
        ],
      },
    ]);
    const previousWrites = rules.mock.calls.length;
    rules.mockRejectedValueOnce(new Error('temporary rule removal failure'));
    if (reason === 'disable') await toggle(false);
    if (reason === 'disconnect') ws.onclose?.(new Event('close') as CloseEvent);
    await vi.advanceTimersByTimeAsync(reason === 'expiry' ? 4000 : 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(rules.mock.calls.length).toBeGreaterThanOrEqual(previousWrites + 2);
    expect(rules.mock.lastCall).toEqual([{ removeRuleIds: [10001], addRules: [] }]);
    if (reason === 'disable') {
      const respond = vi.fn();
      rules.mockRejectedValue(new Error('persistent failure'));
      messages.mock.calls[0]?.[0]({ type: 'usage-stop' }, {}, respond);
      await vi.advanceTimersByTimeAsync(500);
      expect(respond).toHaveBeenCalledWith(false);
      rules.mockResolvedValue(undefined);
      messages.mock.calls[0]?.[0]({ type: 'usage-stop' }, {}, respond);
      await vi.advanceTimersByTimeAsync(0);
      expect(respond).toHaveBeenLastCalledWith(true);
    }
  },
);
