import type { createUsage } from '../usage';
import { expect, it, vi } from 'vitest';
import { inspectUsageInvite, inviteUsage, joinUsage, revokeUsage } from './usage-invite';

it('previews no secret and requires matching consent before configuring a device', async () => {
  const controller = {
    hostUsage: vi.fn(async () => 32100),
    configureLinks: vi.fn<ReturnType<typeof createUsage>['configureLinks']>(),
  };
  const host = '192.168.1.12';
  const code = await inviteUsage(controller, host, 'douyin');
  expect(inspectUsageInvite(code)).toEqual({ host, port: 32100, scope: 'douyin' });
  expect(() => joinUsage(controller, code, 'both')).toThrow('Confirm');
  expect(controller.configureLinks).not.toHaveBeenCalled();
  joinUsage(controller, code, 'douyin');
  const pair = [...controller.configureLinks.mock.calls[0]![0].values()][0]!;
  expect(pair.groups).toEqual(['group:douyin']);
  expect(controller.hostUsage).toHaveBeenCalledWith(
    host,
    expect.any(String),
    pair.secret,
    pair.groups,
  );
  expect(await inviteUsage(controller, host, 'douyin')).not.toEqual(code);
  revokeUsage(controller);
  expect(controller.configureLinks).toHaveBeenLastCalledWith(new Map());
});

it('rejects invalid invitations before changing an existing connection', async () => {
  const controller = {
    hostUsage: vi.fn(async () => 32100),
    configureLinks: vi.fn<ReturnType<typeof createUsage>['configureLinks']>(),
  };
  await expect(inviteUsage(controller, '0.0.0.0', 'both')).rejects.toThrow();
  expect(controller.hostUsage).not.toHaveBeenCalled();
  const secret = 'a'.repeat(64);
  for (const input of [
    'focusloop-v1:192.168.1.1:' + secret,
    ...[
      '8.8.8.8:32100:both',
      '127.0.0.1:32100:both',
      '10.1.1.1:443:both',
      '10.1.1.1:65536:both',
      '10.1.1.1:32100:constructor',
      '10.1.1.1:32100:both:extra',
    ].map((part) => 'focusloop-usage-v1:' + part + ':' + secret),
  ]) {
    expect(() => joinUsage(controller, input, 'both')).toThrow('Invalid usage invitation');
  }
  expect(controller.configureLinks).not.toHaveBeenCalled();
});
