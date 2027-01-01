import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { attachUsagePeer } from './usage-peer';
import { dialUsagePeer, listenForUsagePeer } from './usage-link';

it('rejects public, wildcard and malformed addresses before opening sockets', () => {
  for (const host of ['0.0.0.0', '::', '8.8.8.8', 'example.org', '192.168.01.1', '10.0.0.1/path']) {
    expect(() => dialUsagePeer(host, 12345)).toThrow('Local address');
    expect(() =>
      listenForUsagePeer(host, 'b', 'a'.repeat(64), {
        receiveUsage: () => false,
        outgoingUsage: () => [],
      }),
    ).toThrow('Local address');
  }
  expect(() => dialUsagePeer('192.168.1.1', 443)).toThrow('port');
});

it('accepts only the usage route, refuses browser origins and disconnects on stop', async () => {
  const host = '127.0.0.1';
  const secret = randomBytes(32).toString('hex');
  const row = { day: '2026-12-31', group: 'group:douyin' as const, ms: 30000 };
  const a = { receiveUsage: vi.fn(() => true), outgoingUsage: vi.fn(() => [row]) };
  const b = { receiveUsage: vi.fn(() => true), outgoingUsage: vi.fn(() => []) };
  const listener = listenForUsagePeer(host, 'b', secret, a);
  try {
    const port = await listener.ready;
    for (const [route, origin] of [
      ['/prepare', ''],
      ['/usage/v1', 'https://example.org'],
    ] as const) {
      const invalid = new WebSocket('ws://' + host + ':' + port + route, { origin });
      await expect(once(invalid, 'open')).rejects.toThrow('Unexpected server response');
    }
    expect(a.outgoingUsage).not.toHaveBeenCalled();
    const socket = dialUsagePeer(host, port);
    socket.once('open', () => attachUsagePeer(socket, 'a', secret, b));
    await vi.waitFor(() => expect(b.receiveUsage).toHaveBeenCalledWith('a', row));
    const closed = once(socket, 'close');
    listener.stop();
    await closed;
    expect(socket.readyState).toBe(WebSocket.CLOSED);
  } finally {
    listener.stop();
  }
});
