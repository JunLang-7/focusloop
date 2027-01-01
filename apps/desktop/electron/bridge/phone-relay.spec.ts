import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { expect, it, vi } from 'vitest';
import type * as PhoneLink from '@focusloop/phone-link';
import { createChannel, parsePairing } from '@focusloop/phone-link';
import { changePreparation, startPreparation } from '@focusloop/shared-types';
import { createPreparation } from '../preparation';
import { startRelay } from './relay-server';

let endpoint = '';
vi.mock('@focusloop/phone-link', async (importOriginal) => ({
  ...(await importOriginal<typeof PhoneLink>()),
  relayUrl: () => endpoint,
}));

it('pairs without a LAN address, forwards encrypted updates in both directions and revokes the old room', async () => {
  const broker = startRelay(0);
  await once(broker, 'listening');
  const target = broker.address();
  if (!target || typeof target === 'string') throw Error('No local relay');
  endpoint = 'ws://127.0.0.1:' + target.port + '/focusloop/v1';
  const frames: string[] = [];
  broker.on('connection', (peer) => peer.on('message', (bytes) => frames.push(bytes.toString())));
  let now = 20000;
  const data = new Map<string, string>();
  const store = {
    getMeta: (key: string) => data.get(key) ?? null,
    setMeta: (key: string, value: string) => data.set(key, value),
  };
  const options = {
    store,
    now: () => now,
    address: () => undefined,
    relayHost: 'relay.example.org',
    publish: vi.fn(),
    studying: () => false,
    notify: vi.fn(),
    dismiss: vi.fn(),
  };
  const app = createPreparation(options);
  try {
    expect(app.view().link).toBe('off');
    expect((await app.command('pair')).link).toBe('unavailable');
    expect(broker.clients.size).toBe(0);
    await app.command('pair-relay');
    await vi.waitFor(() => expect(app.view().link).toBe('waiting'));
    expect(app.view().qr).toMatch(/^data:image\/png/);
    const pair = parsePairing(data.get('preparation:phone')!)!;
    expect(pair.host).toBeUndefined();
    const phone = new WebSocket(endpoint);
    const channel = createChannel(pair.key, randomBytes);
    const transcript: string[] = [];
    phone.on('message', (bytes) => transcript.push(bytes.toString()));
    await once(phone, 'open');
    phone.send('phone:' + pair.room);
    await vi.waitFor(() => expect(transcript.length).toBe(2));
    expect(transcript[0]).toBe('ready');
    expect(channel.greet(transcript[1]!)).toBe(true);
    phone.send(channel.hello);
    const first = startPreparation(10000);
    phone.send(channel.encode(first));
    await vi.waitFor(() => expect(transcript.length).toBe(3));
    expect(channel.decode(transcript[2]!)).toEqual(first);
    expect(app.view().link).toBe('relay');
    now = 22000;
    await app.command(3);
    await vi.waitFor(() => expect(transcript.length).toBe(4));
    const moved = changePreparation(first, 3, now);
    expect(channel.decode(transcript[3]!)).toEqual(moved);
    phone.send(channel.encode(changePreparation(moved, 'focus', 24000)));
    await vi.waitFor(() =>
      expect(app.view().history).toEqual([{ openedAt: 10000, focusedAt: 24000 }]),
    );
    expect(frames.every((s) => !s.includes(pair.key) && !s.includes('openedAt'))).toBe(true);
    const disconnected = once(phone, 'close');
    await app.command('unpair');
    await disconnected;
    expect(app.view().link).toBe('off');
    expect(store.getMeta('preparation:phone')).toBe('');
    await app.command('pair-relay');
    await vi.waitFor(() => expect(app.view().link).toBe('waiting'));
    const stale = new WebSocket(endpoint);
    await once(stale, 'open');
    const rejected = once(stale, 'close');
    stale.send('phone:' + pair.room);
    await rejected;
    expect(app.view().link).toBe('waiting');
    expect(app.view().history).toHaveLength(1);
  } finally {
    app.dispose();
    for (const c of broker.clients) c.terminate();
    broker.close();
  }
});
