import { afterEach, expect, it, vi } from 'vitest';
import { createChannel } from '@focusloop/phone-link';
import { changePreparation, startPreparation } from '@focusloop/shared-types';
import { connectPhone } from './connection';

vi.mock('expo-crypto', () => ({
  getRandomValues: (data: Uint8Array) => globalThis.crypto.getRandomValues(data),
}));

const sockets: FakeSocket[] = [];
class FakeSocket {
  static OPEN = 1;
  readyState = 1;
  send = vi.fn<(data: string) => void>();
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() {
    sockets.push(this);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
afterEach(() => {
  sockets.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('sends the offline start on reconnect, ignores stale replies and stops retrying after unpair', () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  const key = '01'.repeat(32);
  const pending = startPreparation(1000);
  const started = changePreparation(pending, 'focus', 22000);
  const current = vi.fn(() => pending);
  const status = vi.fn();
  const receive = vi.fn();
  const client = connectPhone('focusloop-v1:192.168.1.2:' + key, { current, status, receive });
  expect(client).not.toBeNull();
  const first = sockets[0]!;
  first.close();
  current.mockReturnValue(started);
  vi.advanceTimersByTime(5000);
  expect(sockets).toHaveLength(2);
  const second = sockets[1]!;
  const desktop = createChannel(key, (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)));
  second.onopen?.();
  expect(desktop.greet(second.send.mock.calls[0]![0])).toBe(true);
  second.onmessage?.({ data: desktop.hello });
  expect(desktop.decode(second.send.mock.calls[1]![0])).toEqual(started);
  second.onmessage?.({ data: desktop.encode(started) });
  expect(status).toHaveBeenLastCalledWith(true);
  first.onmessage?.({ data: desktop.encode(pending) });
  expect(receive).toHaveBeenCalledExactlyOnceWith(started);
  second.close();
  client?.close();
  vi.advanceTimersByTime(30000);
  expect(sockets).toHaveLength(2);
  expect(status).toHaveBeenLastCalledWith(false);
});
