import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { it, vi, expect } from 'vitest';
import { FRAME_LIMIT } from '@focusloop/phone-link';
import { attachUsagePeer, maintainUsagePeer, usagePeerLifecycle } from './usage-peer';

it('proves pairing before exchanging counters and replays only current totals on reconnect', async () => {
  const secret = randomBytes(32).toString('hex');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: FRAME_LIMIT });
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No address');
  const port = addr.port;
  const row = { day: '2026-12-31', group: 'group:douyin' as const, ms: 8000 };
  const a = { outgoingUsage: vi.fn(() => [{ ...row }]), receiveUsage: vi.fn(() => true) };
  const b = { outgoingUsage: vi.fn(() => [{ ...row, ms: 5000 }]), receiveUsage: vi.fn(() => true) };
  server.on('connection', (s) => attachUsagePeer(s, 'b', secret, a));
  function connect(key: string) {
    const socket = new WebSocket('ws://127.0.0.1:' + port, { maxPayload: FRAME_LIMIT });
    socket.once('open', () => attachUsagePeer(socket, 'a', key, b));
    return socket;
  }
  try {
    await once(connect(randomBytes(32).toString('hex')), 'close');
    expect(a.outgoingUsage).not.toHaveBeenCalled();
    expect(b.outgoingUsage).not.toHaveBeenCalled();
    const socket = connect(secret);
    await vi.waitFor(() => expect(a.receiveUsage).toHaveBeenCalledWith('b', { ...row, ms: 5000 }));
    await vi.waitFor(() => expect(b.receiveUsage).toHaveBeenCalledWith('a', row));
    socket.close();
    await once(socket, 'close');
    row.ms = 33000;
    const dial = vi.fn(
      () =>
        new WebSocket('ws://127.0.0.1:' + port, {
          maxPayload: FRAME_LIMIT,
          handshakeTimeout: 8000,
        }),
    );
    const stop = maintainUsagePeer(dial, 'a', secret, b);
    try {
      await vi.waitFor(() => expect(b.receiveUsage).toHaveBeenLastCalledWith('a', row));
      for (const client of server.clients) client.terminate();
      row.ms = 45000;
      await vi.waitFor(() => expect(b.receiveUsage).toHaveBeenLastCalledWith('a', row), {
        timeout: 3000,
      });
      expect(dial).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
    await vi.waitFor(() => expect(server.clients.size).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(dial).toHaveBeenCalledTimes(2);
  } finally {
    for (const socket of server.clients) socket.terminate();
    server.close();
  }
});

it('halts offline retries during sleep and never reconnects after revocation', () => {
  vi.useFakeTimers();
  try {
    const authorizePeers = vi.fn();
    const dial = vi.fn(() => {
      throw new Error('offline');
    });
    const lifecycle = usagePeerLifecycle({
      authorizePeers,
      outgoingUsage: () => [],
      receiveUsage: () => false,
    });
    const pair = {
      groups: ['group:douyin'] as const,
      secret: randomBytes(32).toString('hex'),
      dial,
    };
    const approved = new Map([['desktop', pair]]);
    lifecycle.configure(approved);
    expect(dial).toHaveBeenCalledOnce();
    lifecycle.suspend();
    vi.advanceTimersByTime(60000);
    expect(dial).toHaveBeenCalledOnce();
    expect(authorizePeers).toHaveBeenCalledOnce();
    lifecycle.resume();
    lifecycle.resume();
    expect(dial).toHaveBeenCalledTimes(2);
    lifecycle.configure(new Map());
    expect(authorizePeers).toHaveBeenLastCalledWith(new Map());
    lifecycle.resume();
    vi.advanceTimersByTime(60000);
    expect(dial).toHaveBeenCalledTimes(2);
    lifecycle.configure(approved);
    lifecycle.shutdown();
    lifecycle.resume();
    expect(dial).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
