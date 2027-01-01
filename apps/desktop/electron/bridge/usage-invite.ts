import { randomBytes, randomUUID } from 'node:crypto';
import { privateAddress } from '@focusloop/phone-link';
import type { SharedGroup } from '@focusloop/agent-core';
import type { createUsage } from '../usage';
import { dialUsagePeer } from './usage-link';

type Controller = Pick<ReturnType<typeof createUsage>, 'hostUsage' | 'configureLinks'>;
const scopes = {
  douyin: ['group:douyin'],
  browsers: ['group:browsers'],
  both: ['group:douyin', 'group:browsers'],
} as const satisfies Record<string, readonly SharedGroup[]>;
type Scope = keyof typeof scopes;

function validate(host: string, scope: string) {
  if (!privateAddress(host) || !Object.hasOwn(scopes, scope))
    throw new Error('Invalid usage invitation');
}

/** Session-only bearer invitation. Keep out of logs, persistent preferences and preparation pairing. */
export async function inviteUsage(controller: Controller, host: string, scope: Scope) {
  validate(host, scope);
  const secret = randomBytes(32).toString('hex');
  const port = await controller.hostUsage(host, randomUUID(), secret, scopes[scope]);
  return ['focusloop-usage-v1', host, port, scope, secret].join(':');
}

export function inspectUsageInvite(code: string) {
  if (typeof code !== 'string' || code.length > 128) throw new Error('Invalid usage invitation');
  const parts = code.split(':');
  const [prefix, host, port, scope, secret] = parts;
  if (
    parts.length !== 5 ||
    prefix !== 'focusloop-usage-v1' ||
    !host ||
    !scope ||
    !port ||
    !secret ||
    !/^[1-9][0-9]{3,4}$/.test(port) ||
    Number(port) < 1024 ||
    Number(port) > 65535 ||
    !/^[0-9a-f]{64}$/.test(secret)
  )
    throw new Error('Invalid usage invitation');
  validate(host, scope);
  return { host, port: Number(port), scope: scope as Scope };
}

/** Joining requires separate confirmation of exactly the groups shown in the preview. */
export function joinUsage(controller: Controller, code: string, confirmed: Scope) {
  const { host, port, scope } = inspectUsageInvite(code);
  if (scope !== confirmed) throw new Error('Confirm the selected usage groups');
  const secret = code.slice(-64);
  controller.configureLinks(
    new Map([
      [
        randomUUID(),
        {
          groups: scopes[scope],
          secret,
          dial: () => dialUsagePeer(host, port),
        },
      ],
    ]),
  );
}

export function revokeUsage(controller: Controller) {
  controller.configureLinks(new Map());
}
