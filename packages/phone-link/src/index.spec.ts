import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { startPreparation } from '@focusloop/shared-types';
import { createChannel, parsePairing } from './index';

const key = randomBytes(32).toString('hex');

it('only accepts a local IP and one complete pairing secret', () => {
  const code = (host: string) => 'focusloop-v1:' + host + ':' + key;
  for (const host of ['10.0.0.1', '192.168.1.2', '172.18.4.1'])
    expect(parsePairing(code(host))).toEqual({ host, key });
  for (const host of [
    '10.0.0.256',
    '127.0.0.1',
    '172.32.1.1',
    '8.8.8.8',
    '10.0.0.1/',
    '10.1.002.1',
  ])
    expect(parsePairing(code(host))).toBeNull();
  expect(parsePairing(code('10.0.0.1').slice(0, -1))).toBeNull();
});

it('accepts authenticated timer updates once on this connection only', () => {
  const a = createChannel(key, randomBytes);
  const b = createChannel(key, randomBytes);
  expect(a.greet(b.hello)).toBe(true);
  expect(b.greet(a.hello)).toBe(true);
  const round = startPreparation(1234567);
  const frame = a.encode(round);
  expect(b.decode(frame + '11')).toBeNull();
  expect(b.decode(frame)).toEqual(round);
  expect(b.decode(frame)).toBeNull();
  expect(a.decode(b.encode(round))).toEqual(round);
  const c = createChannel(key, randomBytes);
  c.greet(a.hello);
  expect(c.decode(frame)).toBeNull();
});

it('reads an opt-in relay invitation without weakening local QR validation', () => {
  const room = randomBytes(16).toString('hex');
  const code = 'focusloop-v2:192.168.2.1:relay.example.org:' + room + ':' + key;
  expect(parsePairing(code)).toEqual({
    host: '192.168.2.1',
    relay: 'relay.example.org',
    room,
    key,
  });
  expect(parsePairing(code.replace('192.168.2.1', '-'))?.host).toBeUndefined();
  for (const relay of [
    'user@relay.org',
    'relay.org/path',
    'localhost',
    '127.0.0.1',
    'a.org?key',
    'relay.org:80',
  ]) {
    expect(parsePairing(code.replace('relay.example.org', relay))).toBeNull();
  }
  expect(parsePairing(code.replace('192.168.2.1', '8.8.8.8'))).toBeNull();
  expect(parsePairing(code.replace(room, room.slice(1)))).toBeNull();
});
