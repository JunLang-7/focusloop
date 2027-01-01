import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes, utf8ToBytes, bytesToUtf8 } from '@noble/ciphers/utils.js';
import { readPreparation, type Preparation } from '@focusloop/shared-types';

export const PHONE_PORT = 47826;
export const FRAME_LIMIT = 1024;
export function privateAddress(host: string): boolean {
  const parts = host.split('.');
  if (
    parts.length !== 4 ||
    !parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) < 256)
  )
    return false;
  const [a, b] = parts.map(Number);
  return (
    a === 10 || (a === 192 && b === 168) || (a === 172 && b !== undefined && b >= 16 && b <= 31)
  );
}

export interface Pairing {
  key: string;
  host?: string;
  relay?: string;
  room?: string;
}

/** QR codes contain a DNS name only. The scheme, port and path are fixed by the clients. */
export function isRelayHost(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 180) return false;
  const labels = value.split('.');
  return (
    labels.length >= 2 &&
    /^[a-z]{2,63}$/.test(labels.at(-1)!) &&
    labels.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  );
}

export function relayUrl(host: string) {
  if (!isRelayHost(host)) throw new Error('Invalid relay host');
  return 'wss://' + host + '/focusloop/v1';
}

export function parsePairing(text: string): Pairing | null {
  const match = /^focusloop-v1:([0-9.]{7,15}):([0-9a-f]{64})$/.exec(text);
  if (match?.[1] && match[2] && privateAddress(match[1])) return { host: match[1], key: match[2] };
  const extended =
    /^focusloop-v2:([0-9.]{7,15}|-):([a-z0-9.-]{3,180}):([0-9a-f]{32}):([0-9a-f]{64})$/.exec(text);
  if (!extended) return null;
  const [, address, relay, room, key] = extended;
  if (!address || !isRelayHost(relay) || !room || !key) return null;
  if (address !== '-' && !privateAddress(address)) return null;
  return { host: address === '-' ? undefined : address, relay, room, key };
}

/**
 * The QR secret never crosses the socket. Each direction authenticates both fresh greetings
 * and its own message number, so recordings from another connection cannot restart a timer.
 */
export function createChannel(secret: string, random: (length: number) => Uint8Array) {
  const key = hexToBytes(secret);
  const hello = bytesToHex(random(16));
  let peer = '';
  let sent = 0;
  let received = 0;
  const aad = (from: string, to: string, index: number) =>
    utf8ToBytes(['focusloop-v1', from, to, index].join('/'));
  return {
    hello,
    greet(value: string) {
      if (peer || !/^[0-9a-f]{32}$/.test(value) || value === hello) return false;
      peer = value;
      return true;
    },
    encode(round: Preparation) {
      if (!peer) throw new Error('Missing greeting');
      const nonce = random(24);
      const cipher = xchacha20poly1305(key, nonce, aad(hello, peer, sent++));
      return bytesToHex(nonce) + bytesToHex(cipher.encrypt(utf8ToBytes(JSON.stringify(round))));
    },
    decode(frame: string): Preparation | null {
      if (!peer || frame.length > FRAME_LIMIT || frame.length < 80) return null;
      try {
        const nonce = hexToBytes(frame.slice(0, 48));
        const cipher = xchacha20poly1305(key, nonce, aad(peer, hello, received));
        const clear = cipher.decrypt(hexToBytes(frame.slice(48)));
        const round = readPreparation(JSON.parse(bytesToUtf8(clear)));
        if (round) received++;
        return round;
      } catch {
        return null;
      }
    },
  };
}
