import type * as React from 'react';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { startPreparation } from '@focusloop/shared-types';
import App from './App';
const m = vi.hoisted(() => ({
  slots: [] as any[],
  i: 0,
  writes: vi.fn(),
  read: vi.fn(),
  alert: vi.fn(),
  active: vi.fn(),
  pair: vi.fn(),
  remind: vi.fn(),
}));
vi.mock('../../desktop/resources/icon.png', () => ({ default: 1 }));
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<typeof React>()),
  useState: (v: any) => {
    const k = m.i++;
    if (!(k in m.slots)) m.slots[k] = typeof v === 'function' ? v() : v;
    return [m.slots[k], (n: any) => (m.slots[k] = typeof n === 'function' ? n(m.slots[k]) : n)];
  },
  useRef: (v: any) => (m.slots[m.i++] ??= { current: v }),
  useEffect: (fn: () => void | (() => void), deps: unknown[]) => {
    const k = m.i++;
    const prev = m.slots[k];
    if (!prev || deps.some((v, i) => !Object.is(v, prev.deps[i]))) {
      prev?.cleanup?.();
      m.slots[k] = { deps, cleanup: fn() };
    }
  },
}));
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_: string, f: any) => {
      m.active = f;
      return { remove() {} };
    },
  },
  Alert: { alert: m.alert },
  StyleSheet: { create: (v: any) => v },
  Platform: { OS: 'ios' },
  Image: 'Image',
  Text: 'Text',
  View: 'View',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StatusBar: 'StatusBar',
}));
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: 'provider',
  SafeAreaView: 'safe',
}));
vi.mock('expo-camera', () => ({
  CameraView: 'camera',
  useCameraPermissions: () => [{ granted: true }],
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: m.pair,
  deleteItemAsync: m.pair,
}));
vi.mock('expo-notifications', () => ({}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: m.read, setItem: m.writes },
}));
vi.mock('./connection', () => ({ connectPhone: vi.fn() }));
vi.mock('./notifications', () => ({ remind: m.remind }));
function render() {
  m.i = 0;
  const timer = (App() as any).props.children.props.children[1].type;
  const nodes: any[] = [];
  function walk(v: any): string {
    if (Array.isArray(v)) return v.map(walk).join('');
    if (!v?.props) return String(v ?? '');
    const label = walk(v.props.children);
    nodes.push({ ...v.props, label });
    return label;
  }
  const text = walk(timer());
  return {
    text,
    nodes,
    press: (label: string) => nodes.find((n) => n.label === label && n.onPress).onPress(),
  };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  m.slots = [];
  vi.clearAllMocks();
  m.read.mockResolvedValue(null);
  m.remind.mockResolvedValue(true);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});
async function open() {
  render();
  await vi.advanceTimersByTimeAsync(0);
  return render();
}
it('does not overwrite unread history', async () => {
  m.read.mockRejectedValueOnce(Error());
  await open();
  expect(m.writes).not.toHaveBeenCalled();
});
it.each([undefined, '{', '{}', ''])(
  '#326 retries without replacing unread history (%s)',
  async (raw) => {
    if (raw === undefined) m.read.mockRejectedValueOnce(new Error('busy'));
    else m.read.mockResolvedValueOnce(raw);
    const history = [{ openedAt: 1000, focusedAt: 31000 }];
    m.read.mockResolvedValueOnce(JSON.stringify({ round: startPreparation(90000), history }));
    const screen = await open();
    expect(m.writes).not.toHaveBeenCalled();
    expect(m.remind).not.toHaveBeenCalled();
    screen.press('重新读取');
    expect((await open()).text).toContain('00:30');
    expect(m.writes).toHaveBeenCalledTimes(1);
    expect(JSON.parse(m.writes.mock.calls[0]![1]).history).toEqual(history);
  },
);
it('shows actual focus duration after ending', async () => {
  await open();
  await vi.advanceTimersByTimeAsync(30000);
  render().press('开始专注');
  await vi.advanceTimersByTimeAsync(120000);
  render().press('结束专注');
  expect(render().text).toMatch(/0?2:00/);
});
it('gives feedback for a wrong QR', async () => {
  await (await open()).press('连接电脑');
  render()
    .nodes.find((n) => n.onBarcodeScanned)
    .onBarcodeScanned({ data: 'https://example.org' });
  expect(m.pair).not.toHaveBeenCalled();
  expect(m.alert.mock.calls.length > 0 || render().text.includes('不是')).toBe(true);
});
it('keeps explicit opt out on foreground', async () => {
  (await open()).press('这次不计时');
  m.active('active');
  expect(render().text).toContain('再准备一次');
});
it('does not claim a reminder when permission is denied', async () => {
  m.remind.mockResolvedValue(false);
  expect((await open()).text).not.toContain('提醒你');
});
