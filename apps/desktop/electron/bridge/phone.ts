import { randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { WebSocket, WebSocketServer } from 'ws';
import { createChannel, FRAME_LIMIT, PHONE_PORT, privateAddress } from '@focusloop/phone-link';
import type { Preparation } from '@focusloop/shared-types';

export function phoneAddress(): string | undefined {
  return Object.entries(networkInterfaces())
    .filter(([name]) => !/^(utun|tun|docker|veth|bridge|vmnet|vEthernet)/i.test(name))
    .flatMap(([, addresses]) => addresses ?? [])
    .find((item) => !item.internal && item.family === 'IPv4' && privateAddress(item.address))
    ?.address;
}

interface PhoneOptions {
  host: string;
  key: string;
  port?: number;
  merge(round: Preparation): Preparation;
  status(connected: boolean): void;
}

/** Independent of the loopback extension bridge. No session, filesystem, or engine access. */
export async function listenForPhone(options: PhoneOptions) {
  const server = new WebSocketServer({
    host: options.host,
    port: options.port ?? PHONE_PORT,
    maxPayload: FRAME_LIMIT,
    perMessageDeflate: false,
    path: '/prepare',
  });
  const peers = new Map<WebSocket, ReturnType<typeof createChannel>>();
  const lost = new Set<WebSocket>();
  let closed = false;
  await new Promise<void>((resolve, reject) => {
    server.on('error', reject);
    server.once('listening', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No phone port');
  function send(round: Preparation) {
    for (const [socket, channel] of peers) {
      if (socket.readyState === WebSocket.OPEN) socket.send(channel.encode(round));
    }
  }
  server.on('connection', (socket) => {
    if (closed || server.clients.size > 8) {
      socket.terminate();
      return;
    }
    const channel = createChannel(options.key, randomBytes);
    let greeted = false;
    const timeout = setTimeout(() => socket.terminate(), 8000);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearTimeout(timeout);
      lost.delete(socket);
      if (peers.delete(socket) && !closed) options.status(peers.size > 0);
    });
    socket.on('pong', () => lost.delete(socket));
    socket.on('message', (raw, binary) => {
      if (closed || binary) return socket.terminate();
      if (!greeted) {
        greeted = channel.greet(raw.toString());
        if (!greeted) socket.terminate();
        return;
      }
      const round = channel.decode(raw.toString());
      if (!round) return socket.terminate();
      clearTimeout(timeout);
      peers.set(socket, channel);
      try {
        send(options.merge(round));
        options.status(true);
      } catch {
        // A closed store or a peer disappearing during send must not stop local study.
        socket.terminate();
      }
    });
    socket.send(channel.hello);
  });
  const heartbeat = setInterval(() => {
    for (const socket of peers.keys()) {
      if (lost.has(socket)) socket.terminate();
      else {
        lost.add(socket);
        socket.ping();
      }
    }
  }, 15_000);
  return {
    host: options.host,
    port: address.port,
    send,
    close() {
      closed = true;
      clearInterval(heartbeat);
      for (const socket of server.clients) socket.terminate();
      server.close();
    },
  };
}
