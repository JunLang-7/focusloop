import { getRandomValues } from 'expo-crypto';
import { createChannel, parsePairing, PHONE_PORT, relayUrl } from '@focusloop/phone-link';
import type { Preparation } from '@focusloop/shared-types';

export type PhoneStatus = 'connecting' | 'reconnecting' | 'offline' | 'local' | 'relay';
interface ConnectionOptions {
  current(): Preparation;
  receive(round: Preparation): void;
  status?(connected: boolean): void;
  state?(status: PhoneStatus): void;
}

/** A v2 invitation is saved only after consent. Try LAN first on each reconnect. */
export function connectPhone(code: string, options: ConnectionOptions) {
  const pair = parsePairing(code);
  if (!pair) return null;
  const { key, host, relay, room } = pair;
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let send: ((round: Preparation) => void) | null = null;
  let stopped = false;
  function disconnect() {
    clearTimeout(retry);
    clearTimeout(timeout);
    const previous = socket;
    socket = null;
    send = null;
    if (previous && previous.readyState < 2) previous.close();
    options.status?.(false);
  }
  function connect(viaRelay: boolean, initial = false) {
    if (stopped) return;
    disconnect();
    options.state?.(initial ? 'connecting' : 'reconnecting');
    const channel = createChannel(key, (length) => getRandomValues(new Uint8Array(length)));
    let ready = !viaRelay;
    const failed = () => {
      disconnect();
      if (!viaRelay && relay) {
        connect(true);
      } else {
        options.state?.('offline');
        retry = setTimeout(() => connect(!host), 5000);
      }
    };
    let ws: WebSocket;
    try {
      ws = new WebSocket(
        viaRelay ? relayUrl(relay!) : 'ws://' + host + ':' + PHONE_PORT + '/prepare',
      );
    } catch {
      failed();
      return;
    }
    socket = ws;
    const disconnected = () => {
      if (ws === socket) failed();
    };
    timeout = setTimeout(disconnected, viaRelay ? 15000 : relay ? 3500 : 8000);
    ws.onopen = () => {
      if (ws === socket) ws.send(viaRelay ? 'phone:' + room : channel.hello);
    };
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      const frame = event.data;
      if (typeof frame !== 'string') return disconnected();
      if (!ready) {
        if (frame !== 'ready') return disconnected();
        ready = true;
        ws.send(channel.hello);
        return;
      }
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
      options.status?.(true);
      options.state?.(viaRelay ? 'relay' : 'local');
    };
    ws.onerror = ws.onclose = disconnected;
  }
  connect(!host, true);
  return {
    send: (round: Preparation) => send?.(round),
    reconnect() {
      connect(!host);
    },
    close() {
      stopped = true;
      disconnect();
    },
  };
}
