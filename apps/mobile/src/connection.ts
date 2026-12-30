import { getRandomValues } from 'expo-crypto';
import { createChannel, parsePairing, PHONE_PORT } from '@focusloop/phone-link';
import type { Preparation } from '@focusloop/shared-types';

interface ConnectionOptions {
  current(): Preparation;
  receive(round: Preparation): void;
  status(connected: boolean): void;
}

/** Reconnect with the latest local round so a start made offline reaches the other device. */
export function connectPhone(code: string, options: ConnectionOptions) {
  const pair = parsePairing(code);
  if (!pair) return null;
  const { key, host } = pair;
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let send: ((round: Preparation) => void) | null = null;
  function close() {
    clearTimeout(retry);
    clearTimeout(timeout);
    const previous = socket;
    socket = null;
    send = null;
    previous?.close();
    options.status(false);
  }
  function connect() {
    close();
    const channel = createChannel(key, (length) => getRandomValues(new Uint8Array(length)));
    const ws = new WebSocket('ws://' + host + ':' + PHONE_PORT + '/prepare');
    socket = ws;
    const disconnected = () => {
      if (ws !== socket) return;
      close();
      retry = setTimeout(connect, 5000);
    };
    timeout = setTimeout(disconnected, 8000);
    ws.onopen = () => {
      if (ws === socket) ws.send(channel.hello);
    };
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      const frame = event.data;
      if (typeof frame !== 'string') return disconnected();
      if (!send) {
        if (!channel.greet(frame)) return disconnected();
        send = (round) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(channel.encode(round));
        };
        send(options.current());
        return;
      }
      const round = channel.decode(frame);
      if (!round) return disconnected();
      clearTimeout(timeout);
      options.receive(round);
      options.status(true);
    };
    ws.onerror = ws.onclose = disconnected;
  }
  connect();
  return { send: (round: Preparation) => send?.(round), reconnect: connect, close };
}
