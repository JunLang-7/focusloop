import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { createChannel, FRAME_LIMIT, relayUrl } from '@focusloop/phone-link';
import type { Preparation } from '@focusloop/shared-types';

export type RelayStatus = 'waiting' | 'connected' | 'reconnecting';
interface RelayOptions {
  relay: string;
  room: string;
  key: string;
  status(state: RelayStatus): void;
  merge(peer: Preparation): Preparation;
}

/** Register as the desktop. A relay acknowledgement alone never counts as a paired phone. */
export function connectRelay(options: RelayOptions) {
  const url = relayUrl(options.relay);
  let current: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let send: ((round: Preparation) => void) | undefined;

  function connect() {
    const socket = new WebSocket(url, {
      maxPayload: FRAME_LIMIT,
      perMessageDeflate: false,
      handshakeTimeout: 8000,
      followRedirects: false,
    });
    current = socket;
    let phase: 'register' | 'waiting' | 'hello' | 'sync' = 'register';
    const channel = createChannel(options.key, randomBytes);
    let deadline = setTimeout(() => socket.terminate(), 10000);
    function keepAlive() {
      clearTimeout(deadline);
      deadline = setTimeout(() => socket.terminate(), 45000);
    }
    socket.on('open', () => {
      if (current === socket) socket.send('desktop:' + options.room);
    });
    socket.on('ping', () => {
      if (phase === 'waiting' || send) keepAlive();
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      clearTimeout(deadline);
      if (current !== socket) return;
      current = undefined;
      send = undefined;
      options.status('reconnecting');
      retry = setTimeout(connect, 3000);
    });
    socket.on('message', (bytes, binary) => {
      if (current !== socket) return;
      if (binary) return socket.terminate();
      const frame = bytes.toString();
      if (phase === 'register' && frame === 'waiting') {
        phase = 'waiting';
        keepAlive();
        options.status('waiting');
        return;
      }
      if (phase === 'waiting' && frame === 'ready') {
        phase = 'hello';
        clearTimeout(deadline);
        deadline = setTimeout(() => socket.terminate(), 10000);
        socket.send(channel.hello);
        return;
      }
      if (phase === 'hello' && channel.greet(frame)) {
        phase = 'sync';
        return;
      }
      if (phase !== 'sync') return socket.terminate();
      const round = channel.decode(frame);
      if (!round) return socket.terminate();
      try {
        keepAlive();
        send = (value) => {
          if (current === socket && socket.readyState === WebSocket.OPEN) {
            socket.send(channel.encode(value));
          }
        };
        send(options.merge(round));
        options.status('connected');
      } catch {
        socket.terminate();
      }
    });
  }

  connect();
  return {
    send: (value: Preparation) => send?.(value),
    close() {
      clearTimeout(retry);
      const socket = current;
      current = undefined;
      send = undefined;
      socket?.terminate();
    },
  };
}
