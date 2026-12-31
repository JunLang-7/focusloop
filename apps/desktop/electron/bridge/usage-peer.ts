import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import { createUsageChannel, FRAME_LIMIT } from '@focusloop/phone-link';
import type { UsageController } from '../usage';

/** Attach one open socket to a separately authorized pairing. Never reuse phone-preparation credentials. */
export function attachUsagePeer(
  socket: WebSocket,
  peer: string,
  secret: string,
  usage: Pick<UsageController, 'receiveUsage' | 'outgoingUsage' | 'peerOnline'>,
) {
  if (!peer || socket.readyState !== WebSocket.OPEN || !/^[0-9a-f]{64}$/.test(secret))
    throw new Error('Missing usage pairing');
  const channel = createUsageChannel(secret, randomBytes);
  let phase: 'hello' | 'proof' | 'active' | 'closed' = 'hello';
  const session = Symbol();
  let lastPong = Date.now();
  socket.on('pong', () => {
    lastPong = Date.now();
  });
  const sent = new Map<string, number>();
  const timeout = setTimeout(close, 8000);
  let timer: ReturnType<typeof setInterval> | undefined;
  function close() {
    if (phase === 'closed') return;
    if (phase === 'active') usage.peerOnline?.(session, false);
    phase = 'closed';
    clearTimeout(timeout);
    clearInterval(timer);
    socket.terminate();
  }
  function flush() {
    if (phase !== 'active') return;
    try {
      if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > FRAME_LIMIT * 32)
        return close();
      const updates = usage.outgoingUsage(peer);
      const keys = new Set<string>();
      for (const update of updates) {
        const key = update.day + update.group;
        keys.add(key);
        if (sent.get(key) === update.ms) continue;
        socket.send(channel.encode(update));
        sent.set(key, update.ms);
      }
      for (const key of sent.keys()) if (!keys.has(key)) sent.delete(key);
    } catch {
      close();
    }
  }
  socket.on('error', close);
  socket.on('close', close);
  socket.on('message', (data, binary) => {
    if (phase === 'closed') return;
    try {
      const text = data.toString();
      if (binary || text.length > FRAME_LIMIT) return close();
      if (phase === 'hello') {
        if (!channel.greet(text)) return close();
        phase = 'proof';
        socket.send(channel.encode('ready'));
        return;
      }
      const frame = channel.decode(text);
      if (!frame) return close();
      if (phase === 'proof') {
        if (frame !== 'ready') return close();
        clearTimeout(timeout);
        phase = 'active';
        usage.peerOnline?.(session, true);
        lastPong = Date.now();
        timer = setInterval(() => {
          if (Date.now() - lastPong > 15000) return close();
          if (socket.readyState === WebSocket.OPEN && Date.now() - lastPong >= 5000) socket.ping();
          flush();
        }, 2000);
        flush();
        return;
      }
      if (frame === 'ready') return close();
      usage.receiveUsage(peer, frame);
    } catch {
      close();
    }
  });
  socket.send(channel.hello);
  return { close, flush };
}

/** Only start for an authorized peer. Stop on revocation, suspension or shutdown. */
export function maintainUsagePeer(
  dial: () => WebSocket,
  peer: string,
  secret: string,
  usage: Pick<UsageController, 'receiveUsage' | 'outgoingUsage' | 'peerOnline'>,
) {
  let stopped = false;
  let delay = 1000;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let current: WebSocket | undefined;
  let session: ReturnType<typeof attachUsagePeer> | undefined;

  function schedule() {
    if (stopped) return;
    retry = setTimeout(connect, delay);
    delay = Math.min(60000, delay * 2);
  }

  function connect() {
    if (stopped) return;
    let socket: WebSocket;
    try {
      socket = dial();
    } catch {
      schedule();
      return;
    }
    current = socket;
    socket.once('error', () => socket.terminate());
    socket.once('close', () => {
      session = undefined;
      current = undefined;
      schedule();
    });
    socket.once('open', () => {
      if (stopped) return socket.terminate();
      try {
        session = attachUsagePeer(socket, peer, secret, {
          peerOnline: (session, online) => usage.peerOnline?.(session, online),
          receiveUsage: (id, update) => usage.receiveUsage(id, update),
          outgoingUsage: (id) => {
            delay = 1000;
            return usage.outgoingUsage(id);
          },
        });
      } catch {
        socket.terminate();
      }
    });
  }

  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    if (session) session.close();
    else current?.terminate();
  };
}

/** Suspension keeps accepted totals for offline enforcement. Revocation forgets them. */
export function usagePeerLifecycle(
  usage: Pick<UsageController, 'authorizePeers' | 'receiveUsage' | 'outgoingUsage' | 'peerOnline'>,
) {
  type Groups =
    Parameters<UsageController['authorizePeers']>[0] extends ReadonlyMap<string, infer G>
      ? G
      : never;
  type Pair = { secret: string; groups: Groups; dial: () => WebSocket };
  let pairs = new Map<string, Pair>();
  let suspended = false;
  const stops: Array<() => void> = [];
  function stop() {
    for (const close of stops.splice(0)) close();
  }
  function start() {
    if (suspended || stops.length) return;
    for (const [id, pair] of pairs)
      stops.push(maintainUsagePeer(pair.dial, id, pair.secret, usage));
  }
  return {
    configure(approved: ReadonlyMap<string, Pair>) {
      stop();
      pairs.clear();
      const next = new Map<string, Pair>();
      try {
        for (const [id, pair] of approved) {
          if (!id.trim() || !pair.groups.length || !/^[0-9a-f]{64}$/.test(pair.secret))
            throw new Error('Invalid usage pairing');
          next.set(id, { ...pair, groups: [...pair.groups] });
        }
        usage.authorizePeers(new Map([...next].map(([id, pair]) => [id, pair.groups])));
      } catch (error) {
        usage.authorizePeers(new Map());
        throw error;
      }
      pairs = next;
      start();
    },
    suspend() {
      suspended = true;
      stop();
    },
    resume() {
      suspended = false;
      start();
    },
    shutdown() {
      stop();
      pairs.clear();
    },
  };
}
