import { WebSocket, WebSocketServer } from 'ws';

interface Room {
  desktop?: WebSocket;
  phone?: WebSocket;
}

/**
 * Loopback backend for a TLS reverse proxy. Room ids are random routing handles,
 * independent of the pairing secret. No message history or offline queue.
 */
export function startRelay(port: number) {
  const server = new WebSocketServer({
    host: '127.0.0.1',
    port,
    path: '/focusloop/v1',
    maxPayload: 1024,
    perMessageDeflate: false,
  });
  const rooms = new Map<string, Room>();
  const pendingPong = new Set<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of server.clients) {
      if (pendingPong.has(socket)) socket.terminate();
      else {
        pendingPong.add(socket);
        socket.ping();
      }
    }
  }, 15000);
  server.on('close', () => clearInterval(heartbeat));
  server.on('connection', (socket) => {
    socket.on('error', () => socket.terminate());
    if (server.clients.size > 256) return socket.terminate();
    const timeout = setTimeout(() => socket.terminate(), 8000);
    let room: Room | undefined;
    let id = '';
    let peer: 'phone' | 'desktop';
    let greeted = false;
    socket.on('pong', () => pendingPong.delete(socket));
    socket.on('close', () => {
      clearTimeout(timeout);
      pendingPong.delete(socket);
      if (!room || rooms.get(id) !== room) return;
      rooms.delete(id);
      room[peer]?.terminate();
    });
    socket.on('message', (bytes, binary) => {
      if (binary) return socket.terminate();
      const frame = bytes.toString();
      if (!room) {
        const match = /^(desktop|phone):([a-f0-9]{32})$/.exec(frame);
        if (!match?.[2]) return socket.terminate();
        id = match[2];
        const role = match[1] === 'desktop' ? 'desktop' : 'phone';
        const waiting = rooms.get(id);
        if (waiting?.[role] || (!waiting && role === 'phone')) return socket.terminate();
        room = waiting ?? {};
        room[role] = socket;
        rooms.set(id, room);
        clearTimeout(timeout);
        peer = role === 'desktop' ? 'phone' : 'desktop';
        if (role === 'desktop') socket.send('waiting');
        else {
          room.desktop?.send('ready');
          socket.send('ready');
        }
        return;
      }
      const other = room[peer];
      if (!other || other.readyState !== WebSocket.OPEN || other.bufferedAmount > 65536) {
        return socket.terminate();
      }
      const valid = greeted
        ? /^(?:[0-9a-f]{2}){40,512}$/.test(frame)
        : /^[0-9a-f]{32}$/.test(frame);
      if (!valid) return socket.terminate();
      greeted = true;
      other.send(frame);
    });
  });
  return server;
}
