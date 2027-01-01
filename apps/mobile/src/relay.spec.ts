import { afterEach, expect, it, vi } from 'vitest';
import { createChannel } from '@focusloop/phone-link';
import { changePreparation, startPreparation } from '@focusloop/shared-types';
import { connectPhone } from './connection';

vi.mock('expo-crypto', () => ({
  getRandomValues: (data: Uint8Array) => globalThis.crypto.getRandomValues(data),
}));

const peers: Socket[] = [];
class Socket {
  static OPEN = 1;
  readyState = 1;
  send = vi.fn<(data: string) => void>();
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor(readonly url: string) {
    peers.push(this);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
afterEach(() => {
  peers.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('tries LAN first, falls back to WSS, syncs the latest round and ignores the old socket', () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const secret = 'ab'.repeat(32);
  const room = 'cd'.repeat(16);
  const code = ['focusloop-v2', '192.168.2.10', 'relay.example.org', room, secret].join(':');
  const pending = startPreparation(1000);
  const focused = changePreparation(pending, 'focus', 5000);
  const current = vi.fn(() => pending);
  const receive = vi.fn();
  const state = vi.fn();
  const client = connectPhone(code, { current, receive, state });
  expect(peers.map((p) => p.url)).toEqual(['ws://192.168.2.10:47826/prepare']);
  vi.advanceTimersByTime(3500);
  const relay = peers[1]!;
  expect(relay.url).toBe('wss://relay.example.org/focusloop/v1');
  relay.onopen?.();
  expect(relay.send).toHaveBeenCalledExactlyOnceWith('phone:' + room);
  expect(state).not.toHaveBeenCalledWith('relay');
  current.mockReturnValue(focused);
  const desktop = createChannel(secret, (n) => crypto.getRandomValues(new Uint8Array(n)));
  relay.onmessage?.({ data: 'ready' });
  expect(desktop.greet(relay.send.mock.calls[1]![0])).toBe(true);
  relay.onmessage?.({ data: desktop.hello });
  expect(desktop.decode(relay.send.mock.calls[2]![0])).toEqual(focused);
  expect(state).not.toHaveBeenCalledWith('relay');
  relay.onmessage?.({ data: desktop.encode(focused) });
  expect(state).toHaveBeenLastCalledWith('relay');
  peers[0]?.onmessage?.({ data: desktop.encode(pending) });
  expect(receive).toHaveBeenCalledExactlyOnceWith(focused);
  relay.close();
  vi.advanceTimersByTime(5000);
  expect(peers[2]?.url).toBe(peers[0]?.url);
  client?.close();
  vi.advanceTimersByTime(30000);
  expect(peers).toHaveLength(3);
});

it('keeps a local-only QR offline on failure without contacting a relay', () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const state = vi.fn();
  const client = connectPhone('focusloop-v1:10.0.0.10:' + '12'.repeat(32), {
    current: () => startPreparation(1),
    receive: vi.fn(),
    state,
  });
  vi.advanceTimersByTime(8000);
  expect(state).toHaveBeenLastCalledWith('offline');
  vi.advanceTimersByTime(5000);
  expect(peers.map((p) => p.url)).toEqual(Array(2).fill('ws://10.0.0.10:47826/prepare'));
  client?.close();
});
