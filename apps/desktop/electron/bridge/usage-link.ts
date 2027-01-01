import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { FRAME_LIMIT, privateAddress } from '@focusloop/phone-link';
import { attachUsagePeer } from './usage-peer';
import type { UsageController } from '../usage';

type Counters = Pick<UsageController, 'receiveUsage' | 'outgoingUsage' | 'peerOnline'>;
const path = '/usage/v1';

function checkHost(host: string) {
  if (host !== '127.0.0.1' && !privateAddress(host)) throw new Error('Local address required');
}

/** Bind only to the chosen adapter. The caller owns authorization and must stop on revocation. */
export function listenForUsagePeer(
  host: string,
  peer: string,
  secret: string,
  usage: Counters,
  port = 0,
) {
  checkHost(host);
  if (!peer.trim() || !/^[0-9a-f]{64}$/.test(secret)) throw new Error('Missing usage pairing');
  const server = new WebSocketServer({
    host,
    port,
    path,
    maxPayload: FRAME_LIMIT,
    perMessageDeflate: false,
    verifyClient: ({ req }: { req: IncomingMessage }) =>
      !req.headers.origin &&
      !!req.socket.remoteAddress &&
      (host === '127.0.0.1'
        ? req.socket.remoteAddress === host
        : privateAddress(req.socket.remoteAddress)),
  });
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const socket of server.clients) socket.terminate();
    server.close();
  }
  server.on('connection', (socket) => {
    if (stopped || server.clients.size > 2) return socket.terminate();
    attachUsagePeer(socket, peer, secret, usage);
  });
  const ready = new Promise<number>((resolve, reject) => {
    server.once('error', (err) => {
      reject(err);
      stop();
    });
    server.once('close', () => reject(new Error('Usage listener closed')));
    server.once('listening', () => {
      const address = server.address();
      if (!address || typeof address === 'string' || stopped) {
        reject(new Error('No usage address'));
        stop();
        return;
      }
      resolve(address.port);
    });
  });
  return { ready, stop };
}

export function dialUsagePeer(host: string, port: number) {
  checkHost(host);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid usage port');
  return new WebSocket('ws://' + host + ':' + port + path, {
    maxPayload: FRAME_LIMIT,
    perMessageDeflate: false,
    handshakeTimeout: 8000,
    followRedirects: false,
  });
}
