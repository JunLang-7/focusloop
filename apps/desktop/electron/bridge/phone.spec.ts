import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { expect, it, vi } from 'vitest';
import { createChannel } from '@focusloop/phone-link';
import {
  changePreparation,
  mergePreparation,
  startPreparation,
  type Preparation,
} from '@focusloop/shared-types';
import { listenForPhone } from './phone';

it('shares a round in both directions and reconciles an offline start over a real socket', async () => {
  const key = randomBytes(32).toString('hex');
  const status = vi.fn();
  let desktop = startPreparation(20_000);
  const server = await listenForPhone({
    host: '127.0.0.1',
    key,
    port: 0,
    status,
    merge: (peer) => (desktop = mergePreparation(desktop, peer)),
  });
  async function connect(secret: string) {
    const ws = new WebSocket('ws://127.0.0.1:' + server.port + '/prepare');
    const channel = createChannel(secret, randomBytes);
    const hello = once(ws, 'message');
    await once(ws, 'open');
    ws.send(channel.hello);
    expect(channel.greet(String((await hello)[0]))).toBe(true);
    const receive = async () => channel.decode(String((await once(ws, 'message'))[0]));
    return { ws, receive, send: (round: Preparation) => ws.send(channel.encode(round)) };
  }
  try {
    const stranger = await connect(randomBytes(32).toString('hex'));
    stranger.send(startPreparation(1));
    await once(stranger.ws, 'close');
    expect(status).not.toHaveBeenCalled();
    const phone = await connect(key);
    phone.send(startPreparation(5000));
    expect(await phone.receive()).toEqual(startPreparation(5000));
    expect(desktop.openedAt).toBe(5000);
    expect(status).toHaveBeenCalledWith(true);
    desktop = changePreparation(desktop, 'focus', 60_000);
    server.send(desktop);
    expect(await phone.receive()).toEqual(desktop);
    desktop = changePreparation(desktop, 'close', 80_000);
    server.send(desktop);
    expect(await phone.receive()).toEqual(desktop);
    phone.ws.close();
    await once(phone.ws, 'close');
    await vi.waitFor(() => expect(status).toHaveBeenLastCalledWith(false));
    desktop = startPreparation(100_000);
    const returned = await connect(key);
    returned.send(changePreparation(startPreparation(101_000), 'focus', 140_000));
    expect(await returned.receive()).toEqual(
      changePreparation(startPreparation(100_000), 'focus', 140_000),
    );
    expect(desktop.focusedAt).toBe(140_000);
    returned.ws.close();
  } finally {
    server.close();
  }
});
