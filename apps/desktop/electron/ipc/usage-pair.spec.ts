import { expect, it } from 'vitest';
import { parseUsagePair } from './usage-pair';

it('checks scope and rejects malformed requests without echoing invitations', () => {
  const code = 'focusloop-usage-v1:10.1.2.3:3456:douyin:' + 'a'.repeat(64);
  const join = { action: 'join', scope: 'douyin', code };
  expect(parseUsagePair('', join)).toEqual(join);
  expect(parseUsagePair('', { action: 'preview', code })).toEqual({ action: 'preview', code });
  expect(parseUsagePair('', { action: 'revoke' })).toEqual({ action: 'revoke' });
  for (const bad of [
    null,
    [],
    { ...join, scope: 'both' },
    { ...join, extra: true },
    { action: 'invite', scope: 'both', host: '0.0.0.0' },
    { action: 'revoke', code },
  ]) {
    expect(() => parseUsagePair('', bad)).toThrow(/^Invalid usage pairing request$/);
  }
});
